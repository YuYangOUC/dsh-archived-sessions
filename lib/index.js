import { rm } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * dsh-archived-sessions — host half.
 *
 * 管理已归档会话：
 *   GET  /api/archived-sessions/list    → { ok, items: [{id,title,cwd,createdAt}] }
 *   POST /api/archived-sessions/restore → body { sessionIds: [] } → { ok, restored, remaining }
 *   POST /api/archived-sessions/delete  → body { sessionIds: [] } → { ok, deleted, remaining, results }
 *
 * 归档集合保存在 workspace domain 的 archivedSessionIds（通过 storageDomain 读写）；
 * 恢复 = 从集合移除；删除 = 移除 + 用 node:fs 永久删除会话 JSONL 日志目录。
 */
const name = "dsh-archived-sessions";
const inject = ["webServer", "tools"];

const BASE = "/api/archived-sessions";

function json(res, status, payload) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(payload));
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let data = "";
		req.on("data", (chunk) => {
			data += chunk;
			if (data.length > 1e6) {
				req.destroy();
				reject(new Error("request body too large"));
			}
		});
		req.on("end", () => {
			try {
				resolve(data.length ? JSON.parse(data) : {});
			} catch (error) {
				reject(error);
			}
		});
		req.on("error", reject);
	});
}

/** 只接受本机回环来源 + Host 校验，拒绝跨站请求（防 CSRF）。 */
function isTrustedRequest(req) {
	const address = req.socket?.remoteAddress;
	if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
	const host = req.headers?.host;
	if (typeof host !== "string") return false;
	try {
		const hn = new URL(`http://${host}`).hostname;
		if (hn !== "127.0.0.1" && hn !== "::1" && hn !== "[::1]" && hn !== "localhost") return false;
	} catch {
		return false;
	}
	return true;
}

function normalizeIds(input) {
	if (Array.isArray(input)) return input.map(String);
	if (input !== undefined && input !== null && typeof input === "object") {
		if (Array.isArray(input.sessionIds)) return input.sessionIds.map(String);
		if (typeof input.sessionId === "string") return [input.sessionId];
	}
	if (typeof input === "string") return [input];
	return [];
}

function workspaceDomain(ctx) {
	const sd = ctx.get("storageDomain");
	return sd === undefined ? undefined : sd.get("workspace");
}

function readArchivedIds(ctx) {
	const wr = ctx.get("workspaceRegistry");
	if (wr !== undefined && Array.isArray(wr.archivedSessionIds)) return wr.archivedSessionIds.slice();
	const domain = workspaceDomain(ctx);
	if (domain !== undefined) {
		const state = domain.global.get();
		if (state !== undefined && state !== null && Array.isArray(state.archivedSessionIds)) return state.archivedSessionIds.slice();
	}
	return [];
}

async function writeArchivedIds(ctx, ids) {
	const domain = workspaceDomain(ctx);
	if (domain === undefined) throw new Error("workspace domain unavailable (storageDomain/workspace)");
	const current = domain.global.get();
	const next = Object.assign({}, current, { archivedSessionIds: ids });
	await domain.global.set(next);
	try {
		const wr = ctx.get("workspaceRegistry");
		if (wr !== undefined && wr.state !== null && typeof wr.state === "object") wr.state = next;
	} catch {
		// 内存快照同步失败不阻断已落盘的写入
	}
	return next.archivedSessionIds;
}

async function listArchived(ctx) {
	const ids = readArchivedIds(ctx);
	const entries = ids.map((id) => ({ id, title: "", cwd: null, createdAt: null }));
	const sq = ctx.get("sessionQuery");
	if (sq !== undefined && ids.length > 0) {
		const results = await sq.readTitleSnapshots(ids);
		for (let i = 0; i < ids.length; i++) {
			const r = results[i];
			const value = r !== undefined && r.status === "fulfilled" ? r.value : undefined;
			const header = value !== undefined ? value.session : undefined;
			if (value !== undefined && value.title !== undefined && typeof value.title.title === "string") entries[i].title = value.title.title;
			if (header !== undefined) {
				entries[i].cwd = typeof header.cwd === "string" ? header.cwd : null;
				entries[i].createdAt = typeof header.createdAt === "number" ? header.createdAt : null;
			}
		}
	}
	return entries;
}

async function restoreArchived(ctx, ids) {
	const targetSet = new Set(ids);
	const current = readArchivedIds(ctx);
	const restored = [];
	for (const id of current) if (targetSet.has(id)) restored.push(id);
	const remaining = await writeArchivedIds(ctx, current.filter((id) => !targetSet.has(id)));
	return { restored, remaining };
}

async function deleteArchived(ctx, ids) {
	const persistence = ctx.get("sessionPersistence");
	const sessions = ctx.get("sessions");
	const wr = ctx.get("workspaceRegistry");
	const results = [];
	const deleted = [];
	let headers = [];
	if (persistence !== undefined) headers = await persistence.list();
	for (const id of ids) {
		if (sessions !== undefined && sessions.get(id) !== undefined) {
			results.push({ id, status: "skipped", reason: "live session" });
			continue;
		}
		let header;
		for (const h of headers) if (h !== undefined && h.id === id) { header = h; break; }
		if (header === undefined) {
			results.push({ id, status: "skipped", reason: "no persisted header" });
			continue;
		}
		let location;
		try {
			location = persistence !== undefined ? persistence.locate(header) : undefined;
		} catch (error) {
			results.push({ id, status: "error", reason: "locate failed: " + String(error) });
			continue;
		}
		try {
			const current = readArchivedIds(ctx);
			await writeArchivedIds(ctx, current.filter((x) => x !== id));
		} catch (error) {
			results.push({ id, status: "error", reason: "unarchive failed: " + String(error) });
			continue;
		}
		// 从所属 workspace 的 sessionIds 摘除归属，保证归档集合 / workspace 归属 / 磁盘日志三处一致
		if (wr !== undefined) {
			try {
				for (const ws of wr.list()) {
					if (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(id)) {
						await ws.detachSession(id);
						break;
					}
				}
			} catch (error) {
				results.push({ id, status: "partial", reason: "detach failed: " + String(error) });
			}
		}
		const path = location !== undefined ? location.path : undefined;
		if (path === undefined) {
			results.push({ id, status: "unarchived", reason: "no artifact path; log kept" });
			continue;
		}
		try {
			await rm(dirname(path), { recursive: true, force: true });
			deleted.push(id);
			results.push({ id, status: "deleted" });
		} catch (error) {
			results.push({ id, status: "unarchived", reason: "rm error: " + String(error) });
		}
	}
	const remaining = readArchivedIds(ctx);
	return { deleted, remaining, results };
}

function apply(ctx) {
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: BASE,
		handler: async (req, res) => {
			if (!isTrustedRequest(req)) return json(res, 403, { ok: false, error: "forbidden" });
			const sub = new URL(req.url ?? "/", "http://x").pathname.slice(BASE.length).replace(/\/+$/, "") || "/";
			try {
				if (sub === "/list" && req.method === "GET") {
					return json(res, 200, { ok: true, items: await listArchived(ctx) });
				}
				if (sub === "/restore" && req.method === "POST") {
					const body = await readBody(req);
					const r = await restoreArchived(ctx, normalizeIds(body));
					return json(res, 200, { ok: true, restored: r.restored, remaining: r.remaining });
				}
				if (sub === "/delete" && req.method === "POST") {
					const body = await readBody(req);
					const r = await deleteArchived(ctx, normalizeIds(body));
					return json(res, 200, { ok: true, deleted: r.deleted, remaining: r.remaining, results: r.results });
				}
				return json(res, 404, { ok: false, error: "no endpoint " + sub });
			} catch (error) {
				return json(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		}
	}), "dsh-archived-sessions: http routes");

	const render = (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }];
	const tools = [
		{
			name: "archived_sessions_list",
			description: "列出当前所有已归档会话：每个会话的 id、标题、工作目录(cwd)与创建时间(createdAt，毫秒时间戳)。",
			parameters: { type: "object", properties: {} },
			output: { schema: {}, render },
			async execute() {
				const items = await listArchived(ctx);
				return { count: items.length, archived: items };
			}
		},
		{
			name: "archived_sessions_restore",
			description: "恢复（取消归档）一个或多个已归档会话：把它们从归档集合中移除，使其重新出现在会话列表中。不删除任何日志，可逆。",
			parameters: {
				type: "object",
				properties: { sessionIds: { type: "array", items: { type: "string" }, description: "要恢复的已归档会话 id 数组。" } }
			},
			output: { schema: {}, render },
			async execute(args) {
				const r = await restoreArchived(ctx, normalizeIds(args));
				return { restored: r.restored, restoredCount: r.restored.length, remainingArchivedCount: r.remaining.length };
			}
		},
		{
			name: "archived_sessions_delete",
			description: "永久删除一个或多个已归档会话：从归档集合移除，并删除其底层 JSONL 日志文件（不可恢复）。仍在运行的实时会话会被跳过。",
			parameters: {
				type: "object",
				properties: { sessionIds: { type: "array", items: { type: "string" }, description: "要永久删除的已归档会话 id 数组。" } }
			},
			output: { schema: {}, render },
			async execute(args) {
				const r = await deleteArchived(ctx, normalizeIds(args));
				return { deleted: r.deleted, deletedCount: r.deleted.length, remainingArchivedCount: r.remaining.length, results: r.results };
			}
		}
	];
	for (const tool of tools) {
		try {
			ctx.effect(() => ctx.tools.register(tool));
		} catch (error) {
			if (!String(error).includes("already registered")) throw error;
		}
	}
}

export { apply, inject, name };

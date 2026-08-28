window.__ModuleLoader__.load({
	id: "@yuyangouc/dsh-archived-sessions",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const { useState, useEffect, useCallback } = react;
		const e = react.createElement;

		const API = "/api/archived-sessions";
		const CSS_ID = "dsh-archived-sessions-css";
		const CSS = [
			".asm-list{display:flex;flex-direction:column;gap:10px;color:var(--dsw-alias-label-primary,inherit)}",
			".asm-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px;margin-top:12px}",
			".asm-count{font-size:12px;color:var(--dsw-alias-label-tertiary,rgba(128,128,128,.55))}",
			".asm-actions{display:flex;gap:8px;flex:none}",
			".asm-btn{cursor:pointer;border-radius:8px;padding:6px 14px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.3));background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;line-height:1.4;transition:background-color .12s ease,border-color .12s ease}",
			".asm-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}",
			".asm-btn:disabled{opacity:.5;cursor:default}",
			".asm-btn-danger{border-color:var(--dsw-alias-state-error-primary,#c0504d);color:var(--dsw-alias-state-error-primary,#c0504d)}",
			".asm-btn-danger:hover:not(:disabled){background:rgba(192,80,77,.12)}",
			".asm-group{display:flex;flex-direction:column;gap:8px}",
			".asm-group-header{font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary,rgba(128,128,128,.55));padding:2px 2px 0;display:flex;align-items:center;gap:6px}",
			".asm-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.04));border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.25));border-radius:12px;transition:background-color .12s ease,border-color .12s ease}",
			".asm-item:hover{border-color:var(--dsw-alias-border-l1,rgba(128,128,128,.45));background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.07))}",
			".asm-meta{min-width:0}",
			".asm-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".asm-sub{font-size:12px;color:var(--dsw-alias-label-tertiary,rgba(128,128,128,.55));overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:3px}",
			".asm-empty{color:var(--dsw-alias-label-tertiary,rgba(128,128,128,.55));padding:16px 0}",
			".asm-error{color:var(--dsw-alias-state-error-primary,#c0504d);padding:8px 0}"
		].join("\n");
		if (typeof document !== "undefined" && document.getElementById(CSS_ID) === null) {
			const style = document.createElement("style");
			style.id = CSS_ID;
			style.textContent = CSS;
			document.head.appendChild(style);
		}

		async function call(method, body) {
			const r = await fetch(API + "/" + method, {
				method: method === "list" ? "GET" : "POST",
				headers: { "content-type": "application/json" },
				body: method === "list" ? undefined : JSON.stringify(body || {}),
				cache: "no-store"
			});
			let data = {};
			try { data = await r.json(); } catch (err) { /* ignore */ }
			if (!r.ok || data.ok === false) throw new Error((data && data.error) || ("HTTP " + r.status));
			return data;
		}

		function formatTime(ms) {
			if (typeof ms !== "number" || !ms) return "";
			try { return new Date(ms).toLocaleString(); } catch (err) { return ""; }
		}

		/** 按 cwd（工作目录/文件夹）分组；无 cwd 的归入「(无文件夹)」。 */
		function groupItems(items) {
			const groups = [];
			const byPath = new Map();
			for (const item of items) {
				const key = item.cwd || "(无文件夹)";
				let bucket = byPath.get(key);
				if (!bucket) { bucket = []; byPath.set(key, bucket); groups.push({ path: key, items: bucket }); }
				bucket.push(item);
			}
			return groups;
		}

		function ArchivedPanel(props) {
			const [items, setItems] = useState([]);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [busyId, setBusyId] = useState("");
			const [confirmId, setConfirmId] = useState("");
			const [busyAll, setBusyAll] = useState(false);
			const [confirmAll, setConfirmAll] = useState(false);

			const refresh = useCallback(async () => {
				try {
					setError("");
					setLoading(true);
					const data = await call("list");
					setItems(Array.isArray(data.items) ? data.items : []);
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				} finally {
					setLoading(false);
				}
			}, []);

			useEffect(() => { refresh(); }, [refresh]);

			const act = async (method, id) => {
				setBusyId(id);
				setError("");
				try {
					await call(method, { sessionIds: [id] });
					await refresh();
					// 删除会从磁盘移除日志：主动刷新会话列表（session.list 对账），
					// 避免被删会话在 workspace「未分组」中短暂残留。
					if (props && typeof props.onMutated === "function") props.onMutated();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				} finally {
					setBusyId("");
					setConfirmId("");
					setConfirmAll(false);
				}
			};

			const onDelete = (id) => {
				setConfirmAll(false);
				if (confirmId !== id) { setConfirmId(id); return; }
				act("delete", id);
			};

			const actMany = async (method) => {
				setBusyAll(true);
				setError("");
				try {
					await call(method, { sessionIds: items.map((item) => item.id) });
					await refresh();
					if (props && typeof props.onMutated === "function") props.onMutated();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				} finally {
					setBusyAll(false);
					setConfirmAll(false);
					setConfirmId("");
				}
			};

			const onDeleteAll = () => {
				setConfirmId("");
				if (!confirmAll) { setConfirmAll(true); return; }
				actMany("delete");
			};

			if (error) return e("div", { className: "asm-error" }, error);
			if (loading && items.length === 0) return e("div", { className: "asm-empty" }, "加载中…");
			if (items.length === 0) return e("div", { className: "asm-empty" }, "没有已归档的会话。");

			const groups = groupItems(items);
			return e("div", { className: "asm-list" },
				e("div", { className: "asm-toolbar" },
					e("div", { className: "asm-count" }, "共 " + items.length + " 个已归档会话"),
					e("div", { className: "asm-actions" },
						e("button", { className: "asm-btn", disabled: busyAll, onClick: () => { setConfirmId(""); setConfirmAll(false); actMany("restore"); } }, "恢复全部"),
						e("button", { className: "asm-btn asm-btn-danger", disabled: busyAll, onClick: onDeleteAll }, confirmAll ? "确认删除" : "删除全部")
					)
				),
				groups.map((group) =>
					e("div", { key: group.path, className: "asm-group" },
						e("div", { className: "asm-group-header" }, group.path),
						group.items.map((item) => {
							const busy = busyId === item.id;
							const confirming = confirmId === item.id;
							const title = item.title || item.id;
							const sub = item.cwd ? item.cwd + " · " + formatTime(item.createdAt) : formatTime(item.createdAt);
							return e("div", { key: item.id, className: "asm-item" },
								e("div", { className: "asm-meta" },
									e("div", { className: "asm-title", title: title }, title),
									e("div", { className: "asm-sub", title: sub }, sub)
								),
								e("div", { className: "asm-actions" },
									e("button", { className: "asm-btn", disabled: busy, onClick: () => { setConfirmId(""); setConfirmAll(false); act("restore", item.id); } }, "恢复"),
									e("button", { className: "asm-btn asm-btn-danger", disabled: busy, onClick: () => onDelete(item.id) }, confirming ? "确认" : "删除")
								)
							);
						})
					)
				)
			);
		}

		const inject = ["slots", "sessions"];

		function apply(ctx) {
			const refreshSessions = () => {
				try {
					if (ctx.sessions && typeof ctx.sessions.refresh === "function") ctx.sessions.refresh();
				} catch (err) { /* 刷新失败不影响面板本身 */ }
			};
			ctx.slots.inject("settings.section", () => ctx.slots.register(
				{ name: "settings.section", id: "archived-sessions", order: 50, label: "已归档会话" },
				() => e(ArchivedPanel, { onMutated: refreshSessions })
			));
		}

		exports.inject = inject;
		exports.apply = apply;
		return module.exports;
	}
});

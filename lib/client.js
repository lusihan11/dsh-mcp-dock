window.__ModuleLoader__.load({
	id: "dsh-mcp-dock",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		var React = require("react");
		var h = React.createElement;
		var useState = React.useState;
		var useEffect = React.useEffect;

		var ID = "mcp-dock";
		var SLOT_PANEL = "sidebar.panellist";
		var SLOT_MAIN = "main";
		var DEFAULT_ORIGIN = "http://127.0.0.1:7788";
		var ORIGIN_KEY = "mcp-dock:origin";

		function readOrigin() {
			try {
				var v = window.localStorage.getItem(ORIGIN_KEY);
				if (v) return v;
			} catch (e) { /* localStorage 被禁：用默认端口 */ }
			return DEFAULT_ORIGIN;
		}

		function api(path, body) {
			var init = body === undefined
				? { method: "GET" }
				: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
			return fetch(readOrigin() + path, init).then(function (res) {
				if (!res.ok) throw new Error("HTTP " + res.status);
				return res.json();
			});
		}

		function put(obj, key, val) {
			var next = Object.assign({}, obj);
			next[key] = val;
			return next;
		}

		var C = {
			wrap: { padding: "20px 24px", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif", color: "var(--dsw-text-primary, #e6e6e6)", overflow: "auto", height: "100%" },
			bar: { display: "flex", alignItems: "center", gap: "10px", marginBottom: "4px" },
			title: { fontSize: "16px", fontWeight: 600, margin: 0 },
			sub: { fontSize: "12px", opacity: 0.6, marginBottom: "14px", wordBreak: "break-all" },
			section: { border: "1px solid var(--dsw-border-subtle, rgba(255,255,255,0.12))", borderRadius: "10px", overflow: "hidden" },
			row: { display: "grid", gridTemplateColumns: "1.2fr 0.7fr 0.7fr 0.8fr 0.6fr 1.4fr", gap: "8px", padding: "9px 12px", fontSize: "12px", alignItems: "center", borderTop: "1px solid var(--dsw-border-subtle, rgba(255,255,255,0.08))", cursor: "pointer" },
			head: { display: "grid", gridTemplateColumns: "1.2fr 0.7fr 0.7fr 0.8fr 0.6fr 1.4fr", gap: "8px", padding: "9px 12px", fontSize: "11px", opacity: 0.55, background: "var(--dsw-bg-subtle, rgba(255,255,255,0.03))" },
			btn: { fontSize: "12px", padding: "3px 10px", borderRadius: "7px", border: "1px solid var(--dsw-border-subtle, rgba(255,255,255,0.2))", background: "transparent", color: "inherit", cursor: "pointer" },
			mono: { fontFamily: "ui-monospace, Consolas, monospace", fontSize: "11px" },
			card: { marginTop: "14px", border: "1px solid var(--dsw-border-subtle, rgba(255,255,255,0.12))", borderRadius: "10px", padding: "14px 16px" },
			cardTitle: { fontSize: "13px", fontWeight: 600, marginBottom: "10px" },
			input: { width: "100%", background: "transparent", color: "inherit", border: "1px solid var(--dsw-border-subtle, rgba(255,255,255,0.18))", borderRadius: "7px", padding: "5px 8px", fontFamily: "ui-monospace, Consolas, monospace", fontSize: "11px" },
			pre: { margin: "8px 0 0", padding: "10px", background: "rgba(0,0,0,0.25)", borderRadius: "8px", fontSize: "11px", fontFamily: "ui-monospace, Consolas, monospace", whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: "260px", overflow: "auto" },
		};

		function DockGlyph(props) {
			var size = props && typeof props.size === "number" ? props.size : 16;
			return h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
				h("rect", { x: 1.5, y: 1.5, width: 13, height: 13, rx: 3, stroke: "currentColor", strokeWidth: 1.3 }),
				h("path", { d: "M1.5 6h13", stroke: "currentColor", strokeWidth: 1.3 }),
				h("path", { d: "M6 6v8.5", stroke: "currentColor", strokeWidth: 1.3 }));
		}

		function DockPanel() {
			var st = useState(null);
			var state = st[0];
			var setState = st[1];
			var er = useState("");
			var error = er[0];
			var setError = er[1];
			var bs = useState("");
			var busy = bs[0];
			var setBusy = bs[1];
			var vs = useState({});
			var verdicts = vs[0];
			var setVerdicts = vs[1];
			var sl = useState(null);
			var selected = sl[0];
			var setSelected = sl[1];
			var tl = useState({});
			var toolsMap = tl[0];
			var setToolsMap = tl[1];
			var at = useState("{}");
			var argsText = at[0];
			var setArgsText = at[1];
			var ts = useState("");
			var toolName = ts[0];
			var setToolName = ts[1];
			var rs = useState("");
			var result = rs[0];
			var setResult = rs[1];

			function refresh(silent) {
				if (!silent) setError("");
				return api("/api/state").then(function (next) {
					setState(next);
					setError("");
				}).catch(function (e) {
					setError(String((e && e.message) || e));
				});
			}

			function loadTools(id) {
				setToolsMap(function (prev) { return put(prev, id, { loading: true }); });
				api("/api/tools?id=" + encodeURIComponent(id)).then(function (r) {
					if (r && r.ok) {
						setToolsMap(function (prev) { return put(prev, id, { list: r.tools || [] }); });
						if (r.tools && r.tools.length) setToolName(r.tools[0].name);
					} else {
						setToolsMap(function (prev) { return put(prev, id, { error: String((r && r.error) || "load failed") }); });
					}
				}).catch(function (e) {
					setToolsMap(function (prev) { return put(prev, id, { error: String((e && e.message) || e) }); });
				});
			}

			// 2026-12-07：宿主侧的 ui 服务由 DSH 启动时拉起，面板首屏可能比它早约 0.5s。
			// 一次性 refresh 会让用户看到「Failed to fetch」，所以首屏带退避重试；成功后不再轮询。
			useEffect(function () {
				var cancelled = false;
				var attempts = 0;
				function boot() {
					if (cancelled) return;
					attempts++;
					api("/api/state").then(function (next) {
						if (cancelled) return;
						setState(next);
						setError("");
					}).catch(function (e) {
						if (cancelled) return;
						if (attempts < 6) {
							setError("正在等待本地 MCP 拓展坞服务就绪（" + attempts + "/6）…");
							setTimeout(boot, 900);
						} else {
							setError(String((e && e.message) || e) + " — MCP 拓展坞服务未就绪。重启 DSH 会自动拉起；也可手工执行：mcp-dock ui 7788");
						}
					});
				}
				boot();
				return function () { cancelled = true; };
			}, []);

			useEffect(function () {
				if (!selected) return;
				if (toolsMap[selected]) return;
				loadTools(selected);
			}, [selected]);

			function toggle(id) {
				setBusy(id);
				api("/api/toggle", { id: id }).then(function (r) {
					if (r && r.state) setState(r.state);
					else refresh(true);
				}).catch(function (e) { setError(String((e && e.message) || e)); })
				  .then(function () { setBusy(""); });
			}

			function doctor(id) {
				setBusy(id);
				api("/api/doctor", { id: id }).then(function (r) {
					var patch = {};
					patch[id] = String((r && r.verdict) || "?") + (r && r.extra ? " " + r.extra : "");
					setVerdicts(Object.assign({}, verdicts, patch));
				}).catch(function (e) { setError(String((e && e.message) || e)); })
				  .then(function () { setBusy(""); });
			}

			function invoke() {
				if (!selected || !toolName) return;
				var parsed;
				try {
					parsed = argsText.trim() ? JSON.parse(argsText) : {};
				} catch (e) {
					setResult("参数不是合法 JSON：" + String((e && e.message) || e));
					return;
				}
				setBusy("call:" + selected);
				setResult("调用中…（会起一个 MCP 进程，1~3 秒）");
				api("/api/call", { id: selected, tool: toolName, args: parsed }).then(function (r) {
					setResult(typeof r === "string" ? r : JSON.stringify(r, null, 2));
				}).catch(function (e) {
					setResult("失败：" + String((e && e.message) || e));
				}).then(function () { setBusy(""); });
			}

			var servers = state && Array.isArray(state.servers) ? state.servers : [];
			function cell(s, text, key) {
				return h("div", { key: key, style: { opacity: 0.75 } }, text);
			}
			var rows = servers.map(function (s) {
				var v = verdicts[s.id];
				var selStyle = selected === s.id ? { background: "rgba(80,140,255,0.10)" } : null;
				return h("div", {
					key: s.id,
					style: selStyle ? Object.assign({}, C.row, selStyle) : C.row,
					onClick: function () { setSelected(s.id); setResult(""); },
				},
					h("div", null,
						h("div", { style: { fontWeight: 600 } }, s.id),
						v ? h("div", { style: Object.assign({}, C.mono, { opacity: 0.6, marginTop: "2px" }) }, v) : null),
					cell(s, s.kind || "-", "k"),
					cell(s, String(s.version || "-"), "v"),
					cell(s, !s.installed ? "未安装" : (s.enabled === false ? "已停用" : "已启用"), "i"),
					cell(s, s.row ? "有" : "-", "r"),
					h("div", { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
						h("button", { type: "button", style: C.btn, disabled: busy === s.id, onClick: function (ev) { ev.stopPropagation(); toggle(s.id); } }, (s.installed && s.enabled !== false) ? "停用" : "启用"),
						h("button", { type: "button", style: C.btn, disabled: busy === s.id, onClick: function (ev) { ev.stopPropagation(); doctor(s.id); } }, "体检")));
			});

			var detail = null;
			if (selected) {
				var entry = toolsMap[selected];
				var cur = servers.filter(function (s) { return s.id === selected; })[0];
				var body;
				if (!cur || !cur.installed) {
					body = h("div", { style: { fontSize: "12px", opacity: 0.7 } }, "这个服务还没启用，没有工具可列。先点上面的「启用」。");
				} else if (!entry || entry.loading) {
					body = h("div", { style: { fontSize: "12px", opacity: 0.7 } }, "正在起进程读 tools/list…");
				} else if (entry.error) {
					body = h("div", { style: { fontSize: "12px", opacity: 0.8 } }, "读取失败：" + entry.error);
				} else {
					var list = entry.list || [];
					body = h("div", null,
						h("div", { style: { fontSize: "12px", opacity: 0.7, marginBottom: "8px" } }, "工具 " + list.length + " 个（来自 dock 起的临时进程，不是 DSH 那个实例）"),
						h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "12px" } },
							list.map(function (t) {
								return h("span", { key: t.name, style: Object.assign({}, C.mono, { padding: "2px 7px", borderRadius: "6px", background: "rgba(255,255,255,0.07)" }), title: t.description || "" }, t.name);
							})),
						h("div", { style: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "8px" } },
							h("select", {
								value: toolName,
								onChange: function (ev) { setToolName(ev.target.value); },
								style: Object.assign({}, C.input, { width: "auto", minWidth: "240px", cursor: "pointer" }),
							}, list.map(function (t) { return h("option", { key: t.name, value: t.name }, t.name); })),
							h("button", { type: "button", style: C.btn, disabled: busy === "call:" + selected, onClick: invoke }, "调用")),
						h("textarea", {
							value: argsText,
							onChange: function (ev) { setArgsText(ev.target.value); },
							style: Object.assign({}, C.input, { height: "64px", resize: "vertical" }),
							placeholder: "参数 JSON，例如 {} 或 {\"limit\": 3}",
						}),
						result ? h("pre", { style: C.pre }, result) : null);
				}
				detail = h("div", { style: C.card },
					h("div", { style: C.cardTitle }, "工具试用台 · " + selected),
					body);
			}

			return h("div", { style: C.wrap },
				h("div", { style: C.bar },
					h("h2", { style: C.title }, "MCP 拓展坞"),
					h("button", { type: "button", style: C.btn, onClick: function () { refresh(); } }, "刷新"),
					h("button", { type: "button", style: C.btn, onClick: function () { window.open(readOrigin() + "/", "_blank", "noopener"); } }, "网页版")),
				h("div", { style: C.sub }, "服务 " + readOrigin() + " · patch " + String((state && state.patch) || "?") + " · 点一行看工具"),
				error ? h("div", { style: { marginBottom: "12px", padding: "10px 12px", borderRadius: "8px", fontSize: "12px", border: "1px solid rgba(255,120,120,0.4)", color: "#ffb3b3" } },
					"连不上扩展坞服务（" + error + "）。重启 DSH 会自动拉起；也可手工执行：mcp-dock ui") : null,
				state ? h("div", null,
					h("div", { style: C.section },
						h("div", { style: C.head },
							h("span", null, "ID"), h("span", null, "类型"), h("span", null, "版本"),
							h("span", null, "状态"), h("span", null, "patch 行"), h("span", null, "操作")),
						rows.length ? rows : h("div", { style: Object.assign({}, C.row, { opacity: 0.6, cursor: "default" }) }, "清单里没有服务")),
					detail) : h("div", { style: { fontSize: "12px", opacity: 0.6 } }, "加载中…"));
		}

		function apply(ctx) {
			var slots = ctx.slots || ctx.get("slots");
			if (!slots || typeof slots.inject !== "function" || typeof slots.register !== "function") return;
			var disposers = [];
			disposers.push(slots.inject(SLOT_PANEL, function () {
				return slots.register({
					name: SLOT_PANEL,
					id: ID,
					order: 40,
					label: function () { return "MCP 拓展坞"; },
				}, DockGlyph);
			}));
			disposers.push(slots.inject(SLOT_MAIN, function () {
				return slots.register({ name: SLOT_MAIN, key: ID }, DockPanel);
			}));
			ctx.effect(function () {
				return function () {
					for (var i = 0; i < disposers.length; i++) { try { disposers[i](); } catch (e) { /* 已撤 */ } }
					disposers = [];
				};
			});
		}

		module.exports = { name: "dsh-mcp-dock", inject: ["slots"], apply: apply };
		return module.exports;
	}
});

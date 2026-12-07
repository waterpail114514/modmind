import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw, Settings2, Waypoints } from "lucide-react";
import type { ImageConnectionSource, ImageStudioInfo, ImageStudioRouting } from "../../../../../../src/shared/imageStudio";
import { defaultCanvasSettings } from "../../lib/open-canvas/settings";
import type { OpenCanvasRuntime } from "../../lib/open-canvas/runtime";
import { useCanvasStore } from "./upstream/shared/stores/canvas-store";
import { CanvasPopover } from "./canvas-popover";

const customOption = "@custom";

export function CanvasConnection({ runtime, scope, project, visible, onSettings, onError }: {
  runtime: OpenCanvasRuntime; scope: string; project: string; visible: boolean; onSettings: () => void; onError: (message: string) => void;
}) {
  const [info, setInfo] = useState<ImageStudioInfo>();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [secret, setSecret] = useState("");
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(false);
  const [hostedChoices, setHostedChoices] = useState<ImageStudioRouting["choices"]>([]);
  const seq = useRef(0);
  const changing = useRef(false);
  const activeView = useRef(false);
  const invoke = useCallback((action: string, input: Record<string, unknown>) =>
    window.modmind.featurePlugins.invoke("image-studio", action, input, project === "application" ? undefined : project), [project]);
  const report = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : "读取生图连接失败";
  const refresh = useCallback(async () => {
    if (changing.current) return;
    const ticket = ++seq.current;
    setLoading(true);
    try {
      const read = () => invoke("info", { includeModels: true }) as Promise<ImageStudioInfo>;
      let value = await read();
      if (ticket !== seq.current) return;
      // Older versions kept the choice in this account's renderer storage.
      const legacy = "modmind:image-canvas:connection:" + scope;
      if (!value.selection.saved) {
        const hosted = value.selection.connection === "hosted";
        const provider = hosted ? localStorage.getItem(legacy) || "auto" : undefined;
        const catalog = provider && provider !== "auto"
          ? await invoke("info", { imageProvider: provider }) as ImageStudioInfo : value;
        const key = JSON.stringify([legacy, "model", hosted ? "official" : "custom", catalog.capabilities?.routing?.provider]);
        const model = localStorage.getItem(key);
        if (ticket !== seq.current) return;
        if ((provider && provider !== "auto") || (model && catalog.capabilities?.models.includes(model))) {
          setInfo(value);
          await invoke("select-connection", { connection: value.selection.connection, ...(provider ? { imageProvider: provider } : {}), ...(model && catalog.capabilities?.models.includes(model) ? { model } : {}), expectedRevision: value.selection.revision });
          value = await read();
        }
      }
      if (ticket !== seq.current) return;
      setInfo(value);
      const route = value.selection.connection === "custom" ? "custom" : "official";
      const next = defaultCanvasSettings();
      const caps = value.capabilities;
      next.catalogs[route] = caps?.models ?? [];
      next.models[route] = value.selection.model;
      runtime.updateSettings({ ...next, route, hostedProvider: caps?.routing?.provider ?? undefined, sizes: caps?.sizes, modelSizes: caps?.modelSizes, flexibleSizeModels: caps?.flexibleSizeModels });
      onError(value.capabilitiesError || (caps?.models.length ? "" : caps?.routing?.message || "当前线路未返回可用的图片模型"));
    } catch (error) {
      if (ticket === seq.current) {
        runtime.updateSettings(defaultCanvasSettings());
        onError(report(error));
      }
    } finally { if (ticket === seq.current) setLoading(false); }
  }, [invoke, runtime, scope, onError]);

  useEffect(() => {
    if (!visible) return;
    activeView.current = true;
    void refresh();
    const whenVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const unsubscribe = window.modmind.featurePlugins.onEvent("image-studio", "connectionChanged", whenVisible);
    const timer = window.setInterval(whenVisible, 60_000);
    window.addEventListener("focus", whenVisible);
    return () => { activeView.current = false; ++seq.current; unsubscribe(); window.clearInterval(timer); window.removeEventListener("focus", whenVisible); };
  }, [visible, refresh]);

  const change = async (connection: ImageConnectionSource, provider?: string, model?: string, configure = false) => {
    if (!info || changing.current) return;
    changing.current = true;
    const ticket = ++seq.current;
    setLoading(true);
    setProblem("");
    try {
      let expectedRevision = info.selection.revision;
      if (configure) {
        const saved = await invoke("configure-custom-api", { baseUrl: address, apiKey: secret, expectedRevision }) as { revision: string };
        expectedRevision = saved.revision;
        setSecret("");
      }
      try {
        await invoke("select-connection", { connection, ...(provider ? { imageProvider: provider } : {}), ...(model ? { model } : {}), expectedRevision });
      } catch (error) {
        if (configure) { setEditing(false); throw new Error("API 已保存，切换失败。" + report(error)); }
        throw error;
      }
      if (ticket !== seq.current) return;
      setEditing(false);
      if (model) {
        const store = useCanvasStore.getState();
        const selected = store.nodes.filter(node => node.selected);
        if (selected.length === 1 && selected[0].data.nodeType === "image") store.updateNodeData(selected[0].id, { model });
      }
    } catch (error) { if (ticket === seq.current) setProblem(report(error)); }
    finally { changing.current = false; if (activeView.current) await refresh(); }
  };
  const configure = async () => {
    try {
      const saved = await window.modmind.imageStudio.getSettings();
      setAddress(saved.baseUrl); setSecret(""); setProblem(""); setEditing(true);
    } catch (error) { setProblem(report(error)); }
  };
  const close = () => { setAnchor(null); setEditing(false); setSecret(""); setProblem(""); };
  const selection = info?.selection;
  const custom = selection?.connection === "custom";
  useEffect(() => {
    if (!anchor || !visible || !custom || !selection?.hostedAllowed) return;
    let active = true;
    void invoke("info", { connection: "hosted", imageProvider: "auto" }).then(result => {
      if (active) setHostedChoices((result as ImageStudioInfo).capabilities?.routing?.choices ?? []);
    }).catch(() => { if (active) setHostedChoices([]); });
    return () => { active = false; };
  }, [anchor, visible, custom, selection?.hostedAllowed, selection?.revision, invoke]);
  const routing = info?.capabilities?.routing;
  const choices = custom && selection?.hostedAllowed ? hostedChoices : routing?.choices ?? [];
  const provider = selection?.imageProvider || "auto";
  const active = choices.find(item => item.account === routing?.provider)?.label ?? routing?.provider;
  const label = custom ? "自定义图片 API" : provider === "auto" ? (active ? "自动 · " + active : "自动线路") : choices.find(item => item.account === provider)?.label ?? provider;
  const models = info?.capabilities?.models ?? [];
  return <>
    <button className="oc-button oc-connection-trigger" aria-label="生图线路与模型" aria-expanded={!!anchor}
      onClick={event => { if (anchor) close(); else { setAnchor(event.currentTarget); void refresh(); } }}>
      <Waypoints size={14} /><span>{label}</span><ChevronDown size={12} />
    </button>
    {anchor && visible && <CanvasPopover anchor={anchor} role="dialog" label="生图线路与模型" className="oc-connection-popover" onClose={close}>
      <label className="oc-field">生图线路<select aria-label="生图线路" value={custom ? customOption : provider} disabled={!selection || changing.current} onChange={event => {
        const value = event.target.value;
        if (value === customOption && !info?.settings.hasStoredKey) { configure(); return; }
        setEditing(false); setSecret("");
        void change(value === customOption ? "custom" : "hosted", value === customOption ? undefined : value);
      }}>
        {selection?.hostedAllowed !== false && <option value="auto">账号额度 · 自动{active && provider === "auto" ? " · " + active : ""}</option>}
        {!custom && provider !== "auto" && !choices.some(item => item.account === provider) && <option value={provider} disabled>{provider}（已下线）</option>}
        {choices.map(item => <option key={item.account} value={item.account} disabled={!item.available}>{item.label}{item.available ? "" : "（暂不可用）"}</option>)}
        <option value={customOption}>自定义图片 API{info?.settings.hasStoredKey ? "" : "…"}</option>
      </select></label>
      {editing ? <form className="oc-api-form" onSubmit={event => { event.preventDefault(); void change("custom", undefined, undefined, true); }}>
        <label className="oc-field">API 地址<input required type="url" value={address} onChange={event => setAddress(event.target.value)} placeholder="https://…/v1" /></label>
        <label className="oc-field">API Key<input required type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value)} /></label>
        {info?.settings.hasStoredKey && <div className="oc-help">使用这套自定义 API 的项目会共用更新后的地址和 Key。</div>}
        <div className="oc-connection-actions"><button type="button" className="oc-button" onClick={() => { setEditing(false); setSecret(""); }}>返回</button><button className="oc-button" disabled={loading || !address.trim() || !secret.trim()}>保存并使用</button></div>
      </form> : <>
        <label className="oc-field">图片模型<select aria-label="画布图片模型" value={selection?.model ?? ""} disabled={!models.length || changing.current} onChange={event => void change(custom ? "custom" : "hosted", custom ? undefined : provider, event.target.value)}>
          {!models.length && <option value="">{loading ? "正在扫描…" : "暂无可用模型"}</option>}
          {models.map(id => <option key={id}>{id}</option>)}
        </select></label>
        <div className="oc-connection-actions"><button className="oc-button" onClick={() => void refresh()} disabled={loading}><RefreshCw size={13} />刷新</button>
          <button className="oc-button" disabled={!info || loading} onClick={() => { if (info?.settings.syncedFromDevice) { close(); onSettings(); } else configure(); }}><Settings2 size={13} />{info?.settings.syncedFromDevice ? "服务设置" : "配置自定义 API"}</button></div>
      </>}
      {problem && <div role="alert" className="oc-connection-error">{problem}</div>}
    </CanvasPopover>}
  </>;
}

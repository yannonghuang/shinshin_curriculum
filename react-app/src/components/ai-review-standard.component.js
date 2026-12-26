import React, { useCallback, useEffect, useRef, useState } from "react";
import { Prompt } from "react-router-dom";
import AiReviewDataService from "../services/ai-review.service";
import AuthService from "../services/auth.service";
import { consumeSkipUnsavedWarning } from "../utils/unsavedChangesGuard";
import "../curriculum.css";
import { tr, LOCALE } from "../i18n";
import { AiScoringNote } from "./ai-score-items.component";

const POLL_INTERVAL_MS = 3000;
const DEFAULT_LEVELS = ["优秀", "良好", "合格", "待改进"];

const errorText = (e) => (e.response && e.response.data && e.response.data.message) || e.message;
const clone = (o) => JSON.parse(JSON.stringify(o));
const lines = (text) => text.split("\n").map((s) => s.trim()).filter(Boolean);

const SEVERITY_CLASS = { error: "danger", high: "danger", warning: "warning", medium: "warning", low: "secondary" };
const SEVERITY_LABEL = { error: tr("错误"), warning: tr("注意"), high: tr("高"), medium: tr("中"), low: tr("低") };

const cautionCount = (cautions) =>
  cautions ? cautions.structural.length + (cautions.ai ? cautions.ai.items.length : 0) : 0;

// Structural (deterministic) issues plus the AI's "超出资料依据" cautions for
// one human override -- shown live while editing, and again read-only on a
// saved human version as the record of what its operator chose to accept.
const CautionsPanel = ({ cautions }) => {
  if (!cautions) return null;
  const { structural, ai } = cautions;
  if (cautionCount(cautions) === 0) {
    return (
      <div className="alert alert-success mb-2">
        {ai && ai.summary ? tr("AI 核查：{ai.summary}", { "ai.summary": ai.summary }) : tr("未发现问题。")}
      </div>
    );
  }
  return (
    <div className="mb-2">
      {structural.length > 0 && (
        <div className="mb-2">
          <b>{tr("结构核查")}</b>
          {structural.map((c, i) => (
            <div key={i} className={`alert alert-${SEVERITY_CLASS[c.level]} py-1 px-2 mb-1 small`}>
              <span className="badge badge-light mr-2">{SEVERITY_LABEL[c.level]}</span>
              {c.dimension && <b className="mr-1">{c.dimension}{tr("：")}</b>}
              {c.message}
            </div>
          ))}
        </div>
      )}
      {ai && (
        <div>
          <b>{tr("AI 核查（对照学习资源库）")}</b>
          {ai.summary && <div className="small text-muted mb-1">{ai.summary}</div>}
          {ai.items.map((c, i) => (
            <div key={i} className={`alert alert-${SEVERITY_CLASS[c.severity]} py-1 px-2 mb-1 small`}>
              <span className="badge badge-light mr-2">{tr("风险")} {SEVERITY_LABEL[c.severity]}</span>
              {c.dimension && <b className="mr-1">{c.dimension}{tr("：")}</b>}
              {c.change && <div className="text-muted">{tr("变化：{c.change}", { "c.change": c.change })}</div>}
              <div>{c.message}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// Which 学习资源库 material an AI-generated version was built from (backend
// knowledgeTree.js#buildContext provenance): evaluation standards found in
// the library and quoted verbatim, other material quoted verbatim, material
// used only as a summary, and topics used only as background.
const RetrievalSources = ({ retrieval }) => {
  if (!retrieval) return null;
  const where = (x) => `《${x.title}》${x.locator ? `（${x.locator}）` : ""}`;
  const semantic = retrieval.semantic || [];
  // Only versions generated before retrieval dropped LLM routing have these.
  const summarized = retrieval.summarized || [];
  const count =
    retrieval.anchors.length + retrieval.verbatim.length + semantic.length + summarized.length + retrieval.background.length;
  return (
    <details className="mb-3">
      <summary className="small text-muted">
        {tr("依据资料（资料中已有的评价标准 {retrieval.anchors.length} 份，共引用 {count} 项）", { "retrieval.anchors.length": retrieval.anchors.length, count })}
      </summary>
      <div className="small mt-2">
        {retrieval.anchors.length > 0 && (
          <div className="mb-2">
            <b>{tr("资料中已有的评价标准（原文引用，作为标准骨架）")}</b>
            <ul className="mb-0">
              {retrieval.anchors.map((a, i) => (
                <li key={i}>
                  {where(a)}{tr("：")}{a.label}
                  <span className="text-muted"> · {a.topic}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {retrieval.verbatim.length > 0 && (
          <div className="mb-2">
            <b>{tr("原文引用")}</b>
            <ul className="mb-0">
              {retrieval.verbatim.map((v, i) => (
                <li key={i}>
                  {where(v)}
                  {v.label && `：${v.label}`}
                  <span className="text-muted"> · {v.topic}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {semantic.length > 0 && (
          <div className="mb-2">
            <b>{tr("语义匹配片段（原文引用）")}</b>
            <ul className="mb-0">
              {semantic.map((v, i) => (
                <li key={i}>
                  {where(v)}
                  <span className="text-muted">
                    {tr(" · {v.topic} · 相似度 {v.score}", { "v.topic": v.topic, "v.score": v.score })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {summarized.length > 0 && (
          <div className="mb-2">
            <b>{tr("摘要引用")}</b>
            <ul className="mb-0">
              {summarized.map((v, i) => (
                <li key={i}>
                  {tr("《")}{v.title}{tr("》")}<span className="text-muted"> · {v.topic}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {retrieval.background.length > 0 && (
          <div>
            <b>{tr("背景主题")}</b>{tr("：")}{retrieval.background.join(tr("、"))}
          </div>
        )}
      </div>
    </details>
  );
};

const StandardTable = ({ content, kind }) => (
  <>
    {content.overview && <p>{content.overview}</p>}
    <table className="table table-bordered table-sm">
      <thead className="thead-light">
        <tr>
          <th style={{ width: "18%" }}>{tr("评分维度")}</th>
          <th style={{ width: "8%" }}>{tr("分值")}</th>
          <th>{tr("评分要点")}</th>
          <th style={{ width: "34%" }}>{tr("等级描述")}</th>
        </tr>
      </thead>
      <tbody>
        {content.dimensions.map((d, i) => (
          <tr key={i}>
            <td>
              <b>{d.name}</b>
              {d.description && <div className="small text-muted mt-1">{d.description}</div>}
              {d.basis && <div className="small mt-1">{tr("依据：{d.basis}", { "d.basis": d.basis })}</div>}
            </td>
            <td>{d.weight}</td>
            <td>
              <ul className="mb-0 pl-3">
                {d.criteria.map((c, j) => (
                  <li key={j}>{c}</li>
                ))}
              </ul>
            </td>
            <td>
              {d.levels.map((lv, j) => (
                <div key={j} className="small mb-1">
                  <b>
                    {lv.label}
                    {lv.range && `（${lv.range}）`}
                  </b>
                  {tr("：")}{lv.descriptor}
                </div>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    {content.scoringNotes.length > 0 && (
      <div>
        <h6>{tr("评分说明")}</h6>
        <ul>
          {content.scoringNotes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      </div>
    )}
    <AiScoringNote kind={kind} />
  </>
);

// Criteria and 评分说明 are edited one-item-per-line; kept as raw text in the
// draft (criteriaText/notesText) so typing a blank line isn't swallowed
// mid-edit, and only split back into lists when checking/saving.
const toDraft = (content) => ({
  ...clone(content),
  notesText: content.scoringNotes.join("\n"),
  dimensions: content.dimensions.map((d) => ({ ...clone(d), criteriaText: d.criteria.join("\n") })),
});

const fromDraft = (draft) => ({
  title: draft.title,
  overview: draft.overview,
  totalScore: draft.totalScore,
  scoringNotes: lines(draft.notesText),
  dimensions: draft.dimensions.map(({ criteriaText, ...d }) => ({
    ...d,
    weight: Number(d.weight) || 0,
    criteria: lines(criteriaText),
  })),
});

const StandardEditor = ({ draft, onChange }) => {
  const update = (mutate) => {
    const next = clone(draft);
    mutate(next);
    onChange(next);
  };
  const total = draft.dimensions.reduce((sum, d) => sum + (Number(d.weight) || 0), 0);

  return (
    <div>
      <div className="form-group">
        <label className="small mb-1">{tr("标题")}</label>
        <input className="form-control" value={draft.title} onChange={(e) => update((n) => (n.title = e.target.value))} />
      </div>
      <div className="form-group">
        <label className="small mb-1">{tr("总体说明")}</label>
        <textarea
          className="form-control"
          rows={2}
          value={draft.overview}
          onChange={(e) => update((n) => (n.overview = e.target.value))}
        />
      </div>

      <div className={`mb-2 small ${total === draft.totalScore ? "text-success" : "text-danger"}`}>
        {tr("分值合计：{total} / {draft.totalScore}", { total, "draft.totalScore": draft.totalScore })}
      </div>

      {draft.dimensions.map((d, i) => (
        <div key={i} className="card mb-3">
          <div className="card-body py-2">
            <div className="form-row">
              <div className="col-md-5 form-group mb-2">
                <label className="small mb-1">{tr("维度名称")}</label>
                <input
                  className="form-control form-control-sm"
                  value={d.name}
                  onChange={(e) => update((n) => (n.dimensions[i].name = e.target.value))}
                />
              </div>
              <div className="col-md-2 form-group mb-2">
                <label className="small mb-1">{tr("分值")}</label>
                <input
                  type="number"
                  min="0"
                  className="form-control form-control-sm"
                  value={d.weight}
                  onChange={(e) => update((n) => (n.dimensions[i].weight = e.target.value))}
                />
              </div>
              <div className="col-md-5 text-right">
                <button
                  className="btn btn-link btn-sm text-danger"
                  onClick={() => update((n) => n.dimensions.splice(i, 1))}
                >
                  {tr("删除此维度")}
                </button>
              </div>
            </div>
            <div className="form-row">
              <div className="col-md-6 form-group mb-2">
                <label className="small mb-1">{tr("考察内容")}</label>
                <textarea
                  className="form-control form-control-sm"
                  rows={2}
                  value={d.description}
                  onChange={(e) => update((n) => (n.dimensions[i].description = e.target.value))}
                />
              </div>
              <div className="col-md-6 form-group mb-2">
                <label className="small mb-1">{tr("依据")}</label>
                <textarea
                  className="form-control form-control-sm"
                  rows={2}
                  value={d.basis}
                  onChange={(e) => update((n) => (n.dimensions[i].basis = e.target.value))}
                />
              </div>
            </div>
            <div className="form-group mb-2">
              <label className="small mb-1">{tr("评分要点（每行一条）")}</label>
              <textarea
                className="form-control form-control-sm"
                rows={3}
                value={d.criteriaText}
                onChange={(e) => update((n) => (n.dimensions[i].criteriaText = e.target.value))}
              />
            </div>
            <label className="small mb-1">{tr("等级描述")}</label>
            {d.levels.map((lv, j) => (
              <div key={j} className="form-row mb-1">
                <div className="col-2">
                  <input
                    className="form-control form-control-sm"
                    placeholder={tr("等级")}
                    value={lv.label}
                    onChange={(e) => update((n) => (n.dimensions[i].levels[j].label = e.target.value))}
                  />
                </div>
                <div className="col-2">
                  <input
                    className="form-control form-control-sm"
                    placeholder={tr("如 18-20")}
                    value={lv.range}
                    onChange={(e) => update((n) => (n.dimensions[i].levels[j].range = e.target.value))}
                  />
                </div>
                <div className="col-7">
                  <textarea
                    className="form-control form-control-sm"
                    rows={2}
                    placeholder={tr("判定描述")}
                    value={lv.descriptor}
                    onChange={(e) => update((n) => (n.dimensions[i].levels[j].descriptor = e.target.value))}
                  />
                </div>
                <div className="col-1">
                  <button
                    className="btn btn-link btn-sm text-danger p-0"
                    title={tr("删除此等级")}
                    onClick={() => update((n) => n.dimensions[i].levels.splice(j, 1))}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
            <button
              className="btn btn-link btn-sm p-0"
              onClick={() => update((n) => n.dimensions[i].levels.push({ label: "", range: "", descriptor: "" }))}
            >
              {tr("+ 添加等级")}
            </button>
          </div>
        </div>
      ))}

      <button
        className="btn btn-outline-secondary btn-sm mb-3"
        onClick={() =>
          update((n) =>
            n.dimensions.push({
              name: "",
              weight: 0,
              description: "",
              basis: "",
              criteriaText: "",
              levels: DEFAULT_LEVELS.map((label) => ({ label, range: "", descriptor: "" })),
            })
          )
        }
      >
        {tr("+ 添加评分维度")}
      </button>

      <div className="form-group">
        <label className="small mb-1">{tr("评分说明（每行一条）")}</label>
        <textarea
          className="form-control"
          rows={4}
          value={draft.notesText}
          onChange={(e) => update((n) => (n.notesText = e.target.value))}
        />
      </div>
    </div>
  );
};

// AI 点评 -> AI 设计点评标准 / AI 实施点评标准 (expert/admin only), picked
// by `kind` ("design" | "execution"). The standard starts out
// AI-synthesized from 学习资源库 -- for 实施, only the 「实施质量评价指标体系」
// materials -- (see backend services/aiReviewStandard.js);
// experts/admins can then override it. Every override goes through a
// structural + AI check against the same materials, and is saved as a new
// version attributed to its operator along with the cautions they accepted.
// The newest version is the one in effect.
const AiReviewStandard = ({ kind = "design" }) => {
  const isExecution = kind === "execution";
  const pageTitle = isExecution ? tr("AI 实施点评标准") : tr("AI 设计点评标准");
  const [active, setActive] = useState(null);
  const [viewed, setViewed] = useState(null); // a historical version, or null for the active one
  const [versions, setVersions] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");

  const [draft, setDraft] = useState(null); // non-null while editing
  const [baseId, setBaseId] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [changeNote, setChangeNote] = useState("");
  const [check, setCheck] = useState(null); // { cautions, signature } for the current draft
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);

  const autoStarted = useRef(false);
  const activeIdRef = useRef(null);
  const allowed = AuthService.isExpert() || AuthService.isAdmin();
  const editing = !!draft;

  const loadVersions = useCallback(() => {
    AiReviewDataService.listVersions(kind)
      .then((res) => setVersions(res.data))
      .catch(() => {});
  }, [kind]);

  const startGeneration = useCallback(() => {
    setMessage("");
    setGenerating(true);
    AiReviewDataService.generateStandard(kind).catch((e) => {
      setGenerating(false);
      setMessage(errorText(e));
    });
  }, [kind]);

  const refresh = useCallback((opts) => {
    return AiReviewDataService.getStandard(opts, kind)
      .then((res) => {
        const { standard: latest, generating: running, lastError } = res.data;
        // Reload history only when a new version appeared (first load, or a
        // background generation just finished), not on every poll.
        const latestId = latest ? latest.id : null;
        if (latestId !== activeIdRef.current) {
          activeIdRef.current = latestId;
          if (latest) loadVersions();
        }
        setActive(latest);
        setGenerating(running);
        setLoaded(true);
        if (!running && lastError) setMessage(tr("生成失败：{lastError}", { lastError }));
        if (!latest && !running && !lastError && !autoStarted.current) {
          autoStarted.current = true;
          startGeneration();
        }
      })
      .catch((e) => {
        setLoaded(true);
        setMessage(errorText(e));
      });
  }, [startGeneration, loadVersions, kind]);

  useEffect(() => {
    if (allowed) refresh();
  }, [allowed, refresh]);

  useEffect(() => {
    if (!generating) return undefined;
    const timer = setInterval(() => refresh({ background: true }), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [generating, refresh]);

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (!dirty || consumeSkipUnsavedWarning()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty]);

  if (!allowed) {
    return <div className="alert alert-warning">{tr("AI 点评仅对专家和管理员开放。")}</div>;
  }

  const shown = viewed || active;

  const viewVersion = (id) => {
    setMessage("");
    if (active && id === active.id) {
      setViewed(null);
      return;
    }
    AiReviewDataService.getVersion(id, kind)
      .then((res) => setViewed(res.data))
      .catch((e) => setMessage(errorText(e)));
  };

  const startEditing = () => {
    setMessage("");
    setDraft(toDraft(shown.content));
    setBaseId(shown.id);
    setDirty(false);
    setChangeNote("");
    setCheck(null);
  };

  const cancelEditing = () => {
    if (dirty && !window.confirm(tr("放弃未保存的修订吗？"))) return;
    setDraft(null);
    setDirty(false);
    setCheck(null);
  };

  const onDraftChange = (next) => {
    setDraft(next);
    setDirty(true);
    setCheck(null); // any edit invalidates the previous check
  };

  const runCheck = () => {
    setMessage("");
    setChecking(true);
    return AiReviewDataService.checkRevision(fromDraft(draft), baseId, kind)
      .then((res) => {
        setCheck({ cautions: res.data.cautions, signature: res.data.signature });
        return res.data;
      })
      .catch((e) => {
        setMessage(errorText(e));
        return null;
      })
      .finally(() => setChecking(false));
  };

  // Saving always goes through a check first: the operator must have seen
  // the cautions for exactly this draft before it can become the standard.
  const save = async () => {
    if (!check) {
      const result = await runCheck();
      if (result) setMessage(tr("已完成核查，请查看下方提醒后再次点击「保存为新版本」。"));
      return;
    }
    const n = cautionCount(check.cautions);
    if (n > 0 && !window.confirm(tr("核查共提出 {n} 条提醒。确定仍要保存为新版本并立即生效吗？", { n }))) return;

    setSaving(true);
    setMessage("");
    try {
      const res = await AiReviewDataService.saveRevision({
        content: fromDraft(draft),
        baseId,
        changeNote,
        cautions: check.cautions,
        signature: check.signature,
      }, kind);
      setDraft(null);
      setDirty(false);
      setCheck(null);
      setViewed(null);
      activeIdRef.current = res.data.id;
      setActive(res.data);
      loadVersions();
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  // Downloads whichever version is on screen (current, or a historical one
  // picked from 版本历史) as a Word document.
  const exportWord = async () => {
    setMessage("");
    setExporting(true);
    try {
      const resp = await AiReviewDataService.exportVersion(shown.id, kind);
      const url = window.URL.createObjectURL(
        new Blob([resp.data], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })
      );
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", `${isExecution ? "AI实施点评标准" : "AI设计点评标准"}_版本${shown.id}.docx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      setMessage(tr("导出失败。"));
    } finally {
      setExporting(false);
    }
  };

  const hasBlockingError = check && check.cautions.structural.some((c) => c.level === "error");
  const content = shown && shown.content;

  return (
    <div className="container">
      <Prompt when={dirty} message={tr("有未保存的标准修订，确定要离开吗？")} />

      <div className="d-flex justify-content-between align-items-center mb-3">
        <h4 className="mb-0">{pageTitle}</h4>
        {!editing && (
          <div>
            {versions.length > 0 && (
              <button className="btn btn-outline-secondary btn-sm mr-2" onClick={() => setShowHistory(!showHistory)}>
                {tr("版本历史（{versions.length}）", { "versions.length": versions.length })}
              </button>
            )}
            {shown && (
              <button
                className="btn btn-outline-secondary btn-sm mr-2"
                disabled={exporting}
                title={tr("将版本 #{shown.id} 导出为 Word 文档", { "shown.id": shown.id })}
                onClick={exportWord}
              >
                <i className="fas fa-file-word mr-1" />
                {exporting ? tr("导出中…") : tr("导出 Word")}
              </button>
            )}
            {shown && (
              <button
                className="btn btn-outline-primary btn-sm mr-2"
                disabled={generating}
                title={tr("由人工在此版本基础上修改，保存前会对照学习资源库核查，保存为新版本")}
                onClick={startEditing}
              >
                {viewed ? tr("基于此版本人工修订") : tr("人工修订")}
              </button>
            )}
            <button
              className="btn btn-outline-primary btn-sm"
              disabled={generating}
              title={tr("由 AI 根据学习资源库从头制定一份新标准，不保留任何人工修订")}
              onClick={() => {
                const warning =
                  active && active.source === "human"
                    ? tr("当前生效的标准包含人工修订，重新生成将由 AI 从学习资源库重新制定，不会保留这些修订。确定继续吗？")
                    : tr("将基于学习资源库的当前内容重新生成评分标准，之后的 AI 点评将采用新标准。确定继续吗？");
                if (!active || window.confirm(warning)) startGeneration();
              }}
            >
              {generating ? tr("生成中…") : active ? tr("AI 重新生成") : tr("AI 生成标准")}
            </button>
          </div>
        )}
      </div>

      {message && <div className="alert alert-info">{message}</div>}

      {generating && (
        <div className="alert alert-info">
          <span className="spinner-border spinner-border-sm mr-2" role="status" />
          {isExecution
            ? tr("正在分析、综合学习资源库「实施质量评价指标体系」中的材料以生成实施评分标准，通常需要一到两分钟…")
            : tr("正在分析、综合学习资源库中的材料以生成评分标准，通常需要一到两分钟…")}
        </div>
      )}

      {showHistory && !editing && (
        <div className="list-group mb-3">
          {versions.map((v) => (
            <button
              key={v.id}
              className={`list-group-item list-group-item-action py-2 small ${shown && shown.id === v.id ? "active" : ""}`}
              onClick={() => viewVersion(v.id)}
            >
              <b>{tr("版本 #{v.id}", { "v.id": v.id })}</b>
              {active && v.id === active.id && <span className="badge badge-success ml-2">{tr("当前生效")}</span>}
              <span className="ml-2">
                {v.source === "human"
                  ? tr("人工修订{0}，基于 #{v.baseId}", { "0": v.operator ? `（${v.operator.name}）` : "", "v.baseId": v.baseId })
                  : tr("AI 生成")}
              </span>
              <span className="ml-2">{new Date(v.createdAt).toLocaleString(LOCALE)}</span>
              {v.changeNote && <div className={shown && shown.id === v.id ? "" : "text-muted"}>{v.changeNote}</div>}
            </button>
          ))}
        </div>
      )}

      {loaded && !content && !generating && !message && <p className="text-muted">{tr("暂无评分标准。")}</p>}

      {editing ? (
        <div>
          <div className="alert alert-secondary small">
            {tr("正在基于版本 #{baseId} 修订。保存前会进行结构核查，并由 AI 对照学习资源库检查修订是否有材料依据；保存后将成为新的生效版本，并记录您为修订人。", { baseId })}
          </div>
          <StandardEditor draft={draft} onChange={onDraftChange} />

          <div className="form-group">
            <label className="small mb-1">{tr("修订说明")}</label>
            <textarea
              className="form-control"
              rows={2}
              placeholder={tr("说明本次修订的内容与理由")}
              value={changeNote}
              onChange={(e) => setChangeNote(e.target.value)}
            />
          </div>

          {checking && (
            <div className="alert alert-info">
              <span className="spinner-border spinner-border-sm mr-2" role="status" />
              {tr("AI 正在对照学习资源库核查本次修订，可能需要一分钟左右…")}
            </div>
          )}
          {check && <CautionsPanel cautions={check.cautions} />}

          <div className="mb-4">
            <button className="btn btn-outline-primary mr-2" disabled={checking || saving} onClick={runCheck}>
              {tr("AI 核查")}
            </button>
            <button className="btn btn-primary mr-2" disabled={checking || saving || hasBlockingError} onClick={save}>
              {saving ? tr("保存中…") : tr("保存为新版本")}
            </button>
            <button className="btn btn-link" disabled={checking || saving} onClick={cancelEditing}>
              {tr("取消")}
            </button>
          </div>
        </div>
      ) : (
        content && (
          <div>
            {viewed && (
              <div className="alert alert-warning small">
                {tr("正在查看历史版本 #{viewed.id}（非当前生效版本）。", { "viewed.id": viewed.id })}
                <button className="btn btn-link btn-sm p-0 ml-2" onClick={() => setViewed(null)}>
                  {tr("返回当前版本")}
                </button>
              </div>
            )}
            <h5>{content.title}</h5>
            <p className="text-muted small">
              {tr("版本 #{shown.id} ·", { "shown.id": shown.id })} {new Date(shown.createdAt).toLocaleString(LOCALE)}
              {shown.source === "human"
                ? tr(" · 人工修订{0}（基于版本 #{shown.baseId}）", { "0": shown.operator ? `：${shown.operator.name}` : "", "shown.baseId": shown.baseId })
                : tr(" · AI 生成{0}", { "0": shown.aiModel ? `（${shown.aiModel}）` : "" })}
              {Array.isArray(shown.sourceTopicIds) && tr(" · 依据学习资源库 {shown.sourceTopicIds.length} 个主题", { "shown.sourceTopicIds.length": shown.sourceTopicIds.length })}
              {tr(" · 满分 {content.totalScore}", { "content.totalScore": content.totalScore })}
            </p>
            {shown.changeNote && <p className="small">{tr("修订说明：{shown.changeNote}", { "shown.changeNote": shown.changeNote })}</p>}
            {shown.cautions && cautionCount(shown.cautions) > 0 && (
              <details className="mb-3">
                <summary className="small text-muted">{tr("保存时已知悉的核查提醒（{cautionCount(shown.cautions)} 条）", { "cautionCount(shown.cautions)": cautionCount(shown.cautions) })}</summary>
                <div className="mt-2">
                  <CautionsPanel cautions={shown.cautions} />
                </div>
              </details>
            )}
            <RetrievalSources retrieval={shown.retrieval} />
            <StandardTable content={content} kind={kind} />
          </div>
        )
      )}
    </div>
  );
};

export default AiReviewStandard;

import React, { useEffect, useMemo, useState } from "react";
import { Link, useHistory, useLocation } from "react-router-dom";
import Select from "react-select";
import DashboardDataService from "../services/dashboard.service";
import AuthService from "../services/auth.service";
import PlanDataService from "../services/plan.service";
import { PLAN_THEMES } from "../constants/plan-options";
import { schoolFilterOption, schoolOption, useSchools } from "../constants/school-options";
import "../curriculum.css";
import { tr, LOCALE, formatWan } from "../i18n";
import AiScoreItems, { AiScoringNote, AiBonusBadge, AiBonusDetail } from "./ai-score-items.component";

const seasonRank = (season) => (season === "秋季" ? 2 : season === "春季" ? 1 : 0);
const termKey = (p) => `${p.year}|${p.season || ""}`;
const termLabel = (year, season) => tr("{year}年 {1}", { year, "1": season ? tr(season) : tr("未设置学期") });

const EXPORT_FIELDS_STORAGE_KEY = "dashboardExportFields";

const errorText = (e) => (e.response && e.response.data && e.response.data.message) || e.message;

// Blank input = no bound; anything else is clamped to a number.
const parseBound = (text) => (text === "" || text === null || Number.isNaN(Number(text)) ? null : Number(text));

const sortValue = {
  school: (r) => r.schoolName || "",
  // 已提交 before 草稿 on the natural (high→low) direction.
  submitted: (r) => (r.submitted ? 1 : 0),
  general: (r) => r.completion.general,
  lessonDesign: (r) => r.completion.lessonDesign,
  execution: (r) => r.completion.execution,
  aiScore: (r) => (r.aiScore ? r.aiScore.totalScore : null),
  aiExecutionScore: (r) => (r.aiExecutionScore ? r.aiExecutionScore.totalScore : null),
  aiTokens: (r) => r.aiTokensUsed || 0,
};

// Unscored plans always sort last, whichever direction an AI 设计/实施分数 is sorted in
// (same rule as ai-score-review.component.js).
const compareBy = (sortKey, sortDir) => (a, b) => {
  const dir = sortDir === "asc" ? 1 : -1;
  const va = sortValue[sortKey](a);
  const vb = sortValue[sortKey](b);
  if (sortKey === "school") return dir * va.localeCompare(vb, "zh") || a.teacherName.localeCompare(b.teacherName, "zh");
  if (va === null && vb === null) return 0;
  if (va === null) return 1;
  if (vb === null) return -1;
  return dir * (va - vb);
};

const completionClass = (pct) => (pct >= 80 ? "bg-success" : pct >= 40 ? "bg-info" : "bg-warning");

const CompletionBar = ({ pct }) => (
  <div className="d-flex align-items-center">
    <div className="progress flex-grow-1 mr-2" style={{ height: 8 }}>
      <div className={`progress-bar ${completionClass(pct)}`} style={{ width: `${pct}%` }} />
    </div>
    <b>{pct}%</b>
  </div>
);

// aiTokensUsed is the plan's accumulated token count (backend
// services/aiUsage.js) -- shown in 万 once it's past five digits, with the
// exact count on hover; the filter takes 万 too.
const TOKENS_PER_WAN = 10000;
const formatTokens = (tokens) => formatWan(tokens);

const scoreClass = (score) => (score >= 85 ? "text-success" : score >= 60 ? "" : "text-danger");

// The remembered export choice: { keys, seen } -- the columns picked, and
// every column offered when they were picked, so a column added since
// (not in `seen`) still comes on if it's a default one. An older stored
// plain array of keys counts its own keys as all it had seen.
const readStoredExportFields = () => {
  try {
    const stored = JSON.parse(localStorage.getItem(EXPORT_FIELDS_STORAGE_KEY));
    if (Array.isArray(stored)) return { keys: stored, seen: stored };
    if (stored && Array.isArray(stored.keys)) return { keys: stored.keys, seen: Array.isArray(stored.seen) ? stored.seen : stored.keys };
    return null;
  } catch (e) {
    return null;
  }
};

// 数据看板 (admins and experts): every plan in one sortable/filterable table with
// its 总体/分课时设计完成度 (see backend services/planCompletion.js), newest AI 打分 and
// expert reviews, exportable to Excel with a chosen set of columns.
const Dashboard = () => {
  const allowed = AuthService.isAdmin() || AuthService.isExpert();
  const history = useHistory();
  const location = useLocation();

  const [rows, setRows] = useState([]);
  const [exportFields, setExportFields] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [showExportConfig, setShowExportConfig] = useState(false);
  // "<planId>:design" / "<planId>:execution": whose AI 设计/实施分数 breakdown is expanded under its row.
  const [expandedScore, setExpandedScore] = useState(null);
  const [selectedExportFields, setSelectedExportFields] = useState(readStoredExportFields);

  // Filter + sort state, restored from / kept in sync with the URL -- same
  // pattern as plans-hierarchy.component.js, so returning from a plan (its
  // 返回 is a history.goBack()) lands back on the same filtered, sorted view.
  const initialParams = useMemo(() => new URLSearchParams(location.search || ""), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [filterTerm, setFilterTerm] = useState(() => initialParams.get("term") || "");
  const [filterTeacherName, setFilterTeacherName] = useState(() => initialParams.get("teacherName") || "");
  const [filterSchoolName, setFilterSchoolName] = useState(() => initialParams.get("schoolName") || "");
  const [filterTheme, setFilterTheme] = useState(() => initialParams.get("theme") || "");
  // "" (all) | "yes" | "no"
  const [filterSubmitted, setFilterSubmitted] = useState(() => initialParams.get("submitted") || "");
  const [filterAiReviewed, setFilterAiReviewed] = useState(() => initialParams.get("aiReviewed") === "1");
  const [filterAiExecutionReviewed, setFilterAiExecutionReviewed] = useState(() => initialParams.get("aiExecutionReviewed") === "1");
  const [filterExpertReviewed, setFilterExpertReviewed] = useState(() => initialParams.get("expertReviewed") === "1");
  // 种子教师 -- applied server-side (GET /api/dashboard?seedTeacher=1), since
  // the rows don't carry each teacher's isSeed (an expert may filter by it but
  // isn't shown it per teacher; see plan.controller.js#findAll).
  const [filterSeed, setFilterSeed] = useState(() => initialParams.get("seed") === "1");
  const [generalMin, setGeneralMin] = useState(() => initialParams.get("generalMin") || "");
  const [generalMax, setGeneralMax] = useState(() => initialParams.get("generalMax") || "");
  const [lessonMin, setLessonMin] = useState(() => initialParams.get("lessonMin") || "");
  const [lessonMax, setLessonMax] = useState(() => initialParams.get("lessonMax") || "");
  const [executionMin, setExecutionMin] = useState(() => initialParams.get("executionMin") || "");
  const [executionMax, setExecutionMax] = useState(() => initialParams.get("executionMax") || "");
  // "" (all) | "scored" | "unscored"
  const [filterAiScored, setFilterAiScored] = useState(() => initialParams.get("aiScored") || "");
  const [aiScoreMin, setAiScoreMin] = useState(() => initialParams.get("aiScoreMin") || "");
  const [aiScoreMax, setAiScoreMax] = useState(() => initialParams.get("aiScoreMax") || "");
  // The same three for AI 实施分数.
  const [filterAiExecScored, setFilterAiExecScored] = useState(() => initialParams.get("aiExecScored") || "");
  const [aiExecScoreMin, setAiExecScoreMin] = useState(() => initialParams.get("aiExecScoreMin") || "");
  const [aiExecScoreMax, setAiExecScoreMax] = useState(() => initialParams.get("aiExecScoreMax") || "");
  // In 万 tokens.
  const [aiTokensMin, setAiTokensMin] = useState(() => initialParams.get("aiTokensMin") || "");
  const [aiTokensMax, setAiTokensMax] = useState(() => initialParams.get("aiTokensMax") || "");
  const [sortKey, setSortKey] = useState(() => (sortValue[initialParams.get("sort")] ? initialParams.get("sort") : "school"));
  const [sortDir, setSortDir] = useState(() => (initialParams.get("dir") === "desc" ? "desc" : "asc"));

  const [themeOptions, setThemeOptions] = useState(PLAN_THEMES);
  useEffect(() => {
    PlanDataService.getOptions()
      .then((resp) => {
        if (Array.isArray(resp.data && resp.data.themes) && resp.data.themes.length > 0) setThemeOptions(resp.data.themes);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!allowed) return undefined;
    let cancelled = false;
    setLoaded(false);
    DashboardDataService.getAll(filterSeed)
      .then((res) => {
        if (cancelled) return;
        setRows(res.data.rows || []);
        setExportFields(res.data.exportFields || []);
      })
      .catch((e) => !cancelled && setMessage(errorText(e)))
      .then(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [allowed, filterSeed]);

  useEffect(() => {
    const params = new URLSearchParams(location.search || "");
    const setOrDelete = (key, value) => (value ? params.set(key, value) : params.delete(key));
    setOrDelete("term", filterTerm);
    setOrDelete("teacherName", filterTeacherName);
    setOrDelete("schoolName", filterSchoolName);
    setOrDelete("theme", filterTheme);
    setOrDelete("submitted", filterSubmitted);
    setOrDelete("aiReviewed", filterAiReviewed ? "1" : "");
    setOrDelete("aiExecutionReviewed", filterAiExecutionReviewed ? "1" : "");
    setOrDelete("expertReviewed", filterExpertReviewed ? "1" : "");
    setOrDelete("seed", filterSeed ? "1" : "");
    setOrDelete("generalMin", generalMin);
    setOrDelete("generalMax", generalMax);
    setOrDelete("lessonMin", lessonMin);
    setOrDelete("lessonMax", lessonMax);
    setOrDelete("executionMin", executionMin);
    setOrDelete("executionMax", executionMax);
    setOrDelete("aiScored", filterAiScored);
    setOrDelete("aiScoreMin", aiScoreMin);
    setOrDelete("aiScoreMax", aiScoreMax);
    setOrDelete("aiExecScored", filterAiExecScored);
    setOrDelete("aiExecScoreMin", aiExecScoreMin);
    setOrDelete("aiExecScoreMax", aiExecScoreMax);
    setOrDelete("aiTokensMin", aiTokensMin);
    setOrDelete("aiTokensMax", aiTokensMax);
    setOrDelete("sort", sortKey === "school" ? "" : sortKey);
    setOrDelete("dir", sortDir === "asc" ? "" : sortDir);
    const nextSearch = params.toString();
    if (nextSearch !== (location.search || "").replace(/^\?/, "")) {
      history.replace({ pathname: location.pathname, search: nextSearch });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    filterTerm,
    filterTeacherName,
    filterSchoolName,
    filterTheme,
    filterSubmitted,
    filterAiReviewed,
    filterAiExecutionReviewed,
    filterExpertReviewed,
    filterSeed,
    generalMin,
    generalMax,
    lessonMin,
    lessonMax,
    executionMin,
    executionMax,
    filterAiScored,
    aiScoreMin,
    aiScoreMax,
    filterAiExecScored,
    aiExecScoreMin,
    aiExecScoreMax,
    aiTokensMin,
    aiTokensMax,
    sortKey,
    sortDir,
  ]);

  // Only schools/terms that actually have a plan -- same "no dead-end
  // options" narrowing as 全部乡土课程's school dropdown.
  const schools = useSchools();
  const schoolOptions = useMemo(() => {
    const codes = new Set(rows.map((r) => r.schoolCode).filter((c) => c !== null && c !== undefined).map(String));
    return schools.filter((s) => codes.has(String(s.code))).map(schoolOption);
  }, [rows, schools]);

  const termOptions = useMemo(() => {
    const terms = new Map();
    rows.forEach((r) => terms.set(termKey(r), { key: termKey(r), year: r.year, season: r.season }));
    return Array.from(terms.values()).sort((a, b) => (a.year !== b.year ? b.year - a.year : seasonRank(b.season) - seasonRank(a.season)));
  }, [rows]);

  const visibleRows = useMemo(() => {
    const teacherQuery = filterTeacherName.trim().toLowerCase();
    const schoolQuery = filterSchoolName.trim().toLowerCase();
    const gMin = parseBound(generalMin);
    const gMax = parseBound(generalMax);
    const lMin = parseBound(lessonMin);
    const lMax = parseBound(lessonMax);
    const eMin = parseBound(executionMin);
    const eMax = parseBound(executionMax);
    const sMin = parseBound(aiScoreMin);
    const sMax = parseBound(aiScoreMax);
    const scoreBounded = sMin !== null || sMax !== null;
    const xMin = parseBound(aiExecScoreMin);
    const xMax = parseBound(aiExecScoreMax);
    const execBounded = xMin !== null || xMax !== null;
    const tMin = parseBound(aiTokensMin);
    const tMax = parseBound(aiTokensMax);
    return rows
      .filter((r) => {
        const { general, lessonDesign, execution } = r.completion;
        const score = r.aiScore ? r.aiScore.totalScore : null;
        const execScore = r.aiExecutionScore ? r.aiExecutionScore.totalScore : null;
        return (
          (!filterTerm || termKey(r) === filterTerm) &&
          (!teacherQuery || (r.teacherName || "").toLowerCase().includes(teacherQuery)) &&
          (!schoolQuery || (r.schoolName || "").toLowerCase().includes(schoolQuery)) &&
          (!filterTheme || r.theme === filterTheme) &&
          (!filterSubmitted || (filterSubmitted === "yes") === r.submitted) &&
          (!filterAiReviewed || r.aiReviewed) &&
          (!filterAiExecutionReviewed || r.aiExecutionReviewed) &&
          (!filterExpertReviewed || r.expertReviews.count > 0) &&
          (gMin === null || general >= gMin) &&
          (gMax === null || general <= gMax) &&
          (lMin === null || lessonDesign >= lMin) &&
          (lMax === null || lessonDesign <= lMax) &&
          (eMin === null || execution >= eMin) &&
          (eMax === null || execution <= eMax) &&
          (filterAiScored !== "scored" || score !== null) &&
          (filterAiScored !== "unscored" || score === null) &&
          // A score range only makes sense for scored plans.
          (!scoreBounded || (score !== null && (sMin === null || score >= sMin) && (sMax === null || score <= sMax))) &&
          (filterAiExecScored !== "scored" || execScore !== null) &&
          (filterAiExecScored !== "unscored" || execScore === null) &&
          (!execBounded || (execScore !== null && (xMin === null || execScore >= xMin) && (xMax === null || execScore <= xMax))) &&
          (tMin === null || r.aiTokensUsed >= tMin * TOKENS_PER_WAN) &&
          (tMax === null || r.aiTokensUsed <= tMax * TOKENS_PER_WAN)
        );
      })
      .sort(compareBy(sortKey, sortDir));
  }, [
    rows,
    filterTerm,
    filterTeacherName,
    filterSchoolName,
    filterTheme,
    filterSubmitted,
    filterAiReviewed,
    filterAiExecutionReviewed,
    filterExpertReviewed,
    generalMin,
    generalMax,
    lessonMin,
    lessonMax,
    executionMin,
    executionMax,
    filterAiScored,
    aiScoreMin,
    aiScoreMax,
    filterAiExecScored,
    aiExecScoreMin,
    aiExecScoreMax,
    aiTokensMin,
    aiTokensMax,
    sortKey,
    sortDir,
  ]);

  // First click sorts in the column's natural direction (学校 A→Z; 是否提交
  // 已提交 first; 完成度, AI 设计/实施分数 and AI 用量 high→low); clicking the active column
  // again flips it.
  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir(sortDir === "asc" ? "desc" : "asc");
    } else {
      setSortKey(key);
      setSortDir(key === "school" ? "asc" : "desc");
    }
  };
  const sortIcon = (key) => (sortKey !== key ? "fa-sort text-muted" : sortDir === "asc" ? "fa-sort-up" : "fa-sort-down");
  // inputProps: the bounds' own min/max/step -- percentages and scores by default.
  const scoredFilter = (label, value, setValue) => (
    <div className="form-group col-md-2">
      <label>{label}</label>
      <select className="form-control" value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">{tr("全部")}</option>
        <option value="scored">{tr("已打分")}</option>
        <option value="unscored">{tr("未打分")}</option>
      </select>
    </div>
  );

  const rangeFilter = (label, min, setMin, max, setMax, inputProps = { min: 0, max: 100 }) => (
    <div className="form-group col-md-2">
      <label className="text-nowrap">{label}</label>
      <div className="d-flex align-items-center">
        <input className="form-control" type="number" {...inputProps} placeholder={tr("最低")} value={min} onChange={(e) => setMin(e.target.value)} />
        <span className="mx-1">–</span>
        <input className="form-control" type="number" {...inputProps} placeholder={tr("最高")} value={max} onChange={(e) => setMax(e.target.value)} />
      </div>
    </div>
  );
  const sortableTh = (key, label, style) => (
    <th style={{ cursor: "pointer", whiteSpace: "nowrap", ...style }} onClick={() => toggleSort(key)}>
      {label} <i className={`fas ${sortIcon(key)} ml-1`} />
    </th>
  );

  const clearFilters = () => {
    setFilterTerm("");
    setFilterTeacherName("");
    setFilterSchoolName("");
    setFilterTheme("");
    setFilterSubmitted("");
    setFilterAiReviewed(false);
    setFilterAiExecutionReviewed(false);
    setFilterExpertReviewed(false);
    setFilterSeed(false);
    setGeneralMin("");
    setGeneralMax("");
    setLessonMin("");
    setLessonMax("");
    setExecutionMin("");
    setExecutionMax("");
    setFilterAiScored("");
    setAiScoreMin("");
    setAiScoreMax("");
    setFilterAiExecScored("");
    setAiExecScoreMin("");
    setAiExecScoreMax("");
    setAiTokensMin("");
    setAiTokensMax("");
  };

  // Stored choice (if any) wins over the server's defaults; keys no longer
  // offered by the server are dropped.
  const effectiveExportFields = useMemo(() => {
    const offered = new Set(exportFields.map((f) => f.key));
    if (selectedExportFields) {
      const seen = new Set(selectedExportFields.seen);
      const keys = new Set(selectedExportFields.keys.filter((k) => offered.has(k)));
      exportFields.forEach((f) => {
        if (f.defaultOn && !seen.has(f.key)) keys.add(f.key);
      });
      return exportFields.map((f) => f.key).filter((k) => keys.has(k));
    }
    return exportFields.filter((f) => f.defaultOn).map((f) => f.key);
  }, [exportFields, selectedExportFields]);

  const updateExportFields = (keys) => {
    const choice = { keys, seen: exportFields.map((f) => f.key) };
    setSelectedExportFields(choice);
    try {
      localStorage.setItem(EXPORT_FIELDS_STORAGE_KEY, JSON.stringify(choice));
    } catch (e) {
      // Not remembered across visits -- still applies to this one.
    }
  };
  const toggleExportField = (key) => {
    const current = new Set(effectiveExportFields);
    if (current.has(key)) current.delete(key);
    else current.add(key);
    // Kept in the server's column order, not click order.
    updateExportFields(exportFields.map((f) => f.key).filter((k) => current.has(k)));
  };

  const exportExcel = async () => {
    setMessage("");
    setExporting(true);
    try {
      const resp = await DashboardDataService.exportExcel(
        visibleRows.map((r) => r.planId),
        effectiveExportFields
      );
      const url = window.URL.createObjectURL(
        new Blob([resp.data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
      );
      const link = document.createElement("a");
      link.href = url;
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
      link.setAttribute("download", `乡土课程数据看板_${stamp}.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      // responseType is arraybuffer, so a JSON error body arrives as bytes.
      let text = errorText(e);
      try {
        if (e.response && e.response.data instanceof ArrayBuffer) {
          text = JSON.parse(new TextDecoder().decode(e.response.data)).message || text;
        }
      } catch (ignored) {
        // keep errorText's message
      }
      setMessage(text || tr("导出失败。"));
    } finally {
      setExporting(false);
    }
  };

  if (!allowed) {
    return <div className="alert alert-warning">{tr("数据看板仅对管理员和专家开放。")}</div>;
  }

  const avg = (values) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null);
  const avgGeneral = avg(visibleRows.map((r) => r.completion.general));
  const avgLessonDesign = avg(visibleRows.map((r) => r.completion.lessonDesign));
  const avgExecution = avg(visibleRows.map((r) => r.completion.execution));
  const scoredRows = visibleRows.filter((r) => r.aiScore);
  const avgScore = avg(scoredRows.map((r) => r.aiScore.totalScore));
  const execScoredRows = visibleRows.filter((r) => r.aiExecutionScore);
  const avgExecScore = avg(execScoredRows.map((r) => r.aiExecutionScore.totalScore));

  return (
    <div className="container-fluid px-lg-5">
      <div className="d-flex justify-content-between align-items-center mb-3 flex-wrap">
        <h4 className="mb-0">{tr("数据看板")}</h4>
        <div className="position-relative">
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm mr-2"
            onClick={() => setShowExportConfig((prev) => !prev)}
          >
            <i className="fas fa-columns mr-1" />
            {tr("导出字段（{effectiveExportFields.length}）", { "effectiveExportFields.length": effectiveExportFields.length })}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={exporting || visibleRows.length === 0 || effectiveExportFields.length === 0}
            onClick={exportExcel}
          >
            <i className="fas fa-file-excel mr-1" />
            {exporting ? tr("导出中...") : tr("导出 Excel（{visibleRows.length} 行）", { "visibleRows.length": visibleRows.length })}
          </button>
          {showExportConfig && (
            <div className="card shadow-sm pl-dashboard-export-config">
              <div className="card-body p-2">
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <b className="small">{tr("选择导出到 Excel 的字段")}</b>
                  <button type="button" className="close" onClick={() => setShowExportConfig(false)}>
                    <span>&times;</span>
                  </button>
                </div>
                <div className="small mb-2">
                  <button type="button" className="btn btn-link btn-sm p-0 mr-3" onClick={() => updateExportFields(exportFields.map((f) => f.key))}>
                    {tr("全选")}
                  </button>
                  <button type="button" className="btn btn-link btn-sm p-0 mr-3" onClick={() => updateExportFields([])}>
                    {tr("全不选")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-link btn-sm p-0"
                    onClick={() => updateExportFields(exportFields.filter((f) => f.defaultOn).map((f) => f.key))}
                  >
                    {tr("恢复默认")}
                  </button>
                </div>
                <div className="pl-dashboard-export-fields">
                  {exportFields.map((f) => (
                    <div className="custom-control custom-checkbox" key={f.key}>
                      <input
                        type="checkbox"
                        className="custom-control-input"
                        id={`exportField-${f.key}`}
                        checked={effectiveExportFields.includes(f.key)}
                        onChange={() => toggleExportField(f.key)}
                      />
                      <label className="custom-control-label small" htmlFor={`exportField-${f.key}`}>
                        {f.label}
                      </label>
                    </div>
                  ))}
                </div>
                <div className="small text-muted mt-2">{tr("导出当前筛选结果，按当前排序。")}</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {message && <div className="alert alert-danger py-2">{message}</div>}

      <div className="form-row">
        <div className="form-group col-md-3">
          <label>{tr("学期筛选")}</label>
          <select className="form-control" value={filterTerm} onChange={(e) => setFilterTerm(e.target.value)}>
            <option value="">{tr("全部学期")}</option>
            {termOptions.map((t) => (
              <option key={t.key} value={t.key}>
                {termLabel(t.year, t.season)}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group col-md-3">
          <label>{tr("教师姓名筛选")}</label>
          <input
            className="form-control"
            placeholder={tr("按教师姓名搜索")}
            value={filterTeacherName}
            onChange={(e) => setFilterTeacherName(e.target.value)}
          />
        </div>
        <div className="form-group col-md-3">
          <label htmlFor="dashboardSchoolFilter">{tr("学校筛选")}</label>
          <Select
            inputId="dashboardSchoolFilter"
            options={schoolOptions}
            value={schoolOptions.find((o) => o.label === filterSchoolName) || null}
            onChange={(option) => setFilterSchoolName(option ? option.label : "")}
            placeholder={tr("搜索学校（名称/编号）")}
            filterOption={schoolFilterOption}
            isClearable
          />
        </div>
        <div className="form-group col-md-3">
          <label>{tr("主题筛选")}</label>
          <select className="form-control" value={filterTheme} onChange={(e) => setFilterTheme(e.target.value)}>
            <option value="">{tr("全部主题")}</option>
            {themeOptions.map((theme) => (
              <option key={theme} value={theme}>
                {tr(theme)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="form-row">
        <div className="form-group col-md-2">
          <label>{tr("提交状态")}</label>
          <select className="form-control" value={filterSubmitted} onChange={(e) => setFilterSubmitted(e.target.value)}>
            <option value="">{tr("全部")}</option>
            <option value="yes">{tr("已提交")}</option>
            <option value="no">{tr("未提交（草稿）")}</option>
          </select>
        </div>
        {rangeFilter(tr("总体设计完成度（%）"), generalMin, setGeneralMin, generalMax, setGeneralMax)}
        {rangeFilter(tr("分课时设计完成度（%）"), lessonMin, setLessonMin, lessonMax, setLessonMax)}
        {rangeFilter(tr("实施完成度（%）"), executionMin, setExecutionMin, executionMax, setExecutionMax)}
        {scoredFilter(tr("AI 设计打分"), filterAiScored, setFilterAiScored)}
        {rangeFilter(tr("AI 设计分数"), aiScoreMin, setAiScoreMin, aiScoreMax, setAiScoreMax)}
        {scoredFilter(tr("AI 实施打分"), filterAiExecScored, setFilterAiExecScored)}
        {rangeFilter(tr("AI 实施分数"), aiExecScoreMin, setAiExecScoreMin, aiExecScoreMax, setAiExecScoreMax)}
        {rangeFilter(tr("AI 用量（万 tokens）"), aiTokensMin, setAiTokensMin, aiTokensMax, setAiTokensMax, { min: 0, step: "any" })}
        <div className="form-group col-md-2 d-flex align-items-end">
          <button type="button" className="btn btn-link px-0" onClick={clearFilters}>
            {tr("清除筛选")}
          </button>
        </div>
      </div>
      <div className="pl-filter-bar mb-3">
        <button
          type="button"
          className={`pl-filter-toggle pl-filter-toggle-ai ${filterAiReviewed ? "is-active" : ""}`}
          onClick={() => setFilterAiReviewed((prev) => !prev)}
        >
          {tr("AI已设计点评")}
        </button>
        <button
          type="button"
          className={`pl-filter-toggle pl-filter-toggle-ai ${filterAiExecutionReviewed ? "is-active" : ""}`}
          onClick={() => setFilterAiExecutionReviewed((prev) => !prev)}
        >
          {tr("AI已实施点评")}
        </button>
        <button
          type="button"
          className={`pl-filter-toggle pl-filter-toggle-expert ${filterExpertReviewed ? "is-active" : ""}`}
          onClick={() => setFilterExpertReviewed((prev) => !prev)}
        >
          {tr("专家已点评")}
        </button>
        <button
          type="button"
          className={`pl-filter-toggle pl-filter-toggle-seed ${filterSeed ? "is-active" : ""}`}
          onClick={() => setFilterSeed((prev) => !prev)}
          title={tr("只看种子教师的课程")}
        >
          <i className="fas fa-seedling mr-1"></i>{tr("种子教师")}
        </button>
      </div>

      {loaded && (
        <p className="small mb-2">
          {visibleRows.length === rows.length ? tr("共 {rows.length} 个课程", { "rows.length": rows.length }) : tr("筛选出 {visibleRows.length} / {rows.length} 个课程", { "visibleRows.length": visibleRows.length, "rows.length": rows.length })}
          {tr("，已提交 {0} 个", { "0": visibleRows.filter((r) => r.submitted).length })}
          {avgGeneral !== null && tr("，平均总体设计完成度 {avgGeneral}%，平均分课时设计完成度 {avgLessonDesign}%，平均实施完成度 {avgExecution}%", { avgGeneral, avgLessonDesign, avgExecution })}
          {tr("，AI 设计已打分 {0} 个", { "0": scoredRows.length })}
          {avgScore !== null && tr("，AI 设计平均分 {0}", { "0": avgScore })}
          {tr("，AI 实施已打分 {0} 个", { "0": execScoredRows.length })}
          {avgExecScore !== null && tr("，AI 实施平均分 {0}", { "0": avgExecScore })}{tr("。")}
          <span className="text-muted ml-2" title={tr("完成度只看填写了多少（按模板字段的填写比例计算），与 AI 打分无关；AI 打分是把全部课时的内容放在一起整体评价，不按课时分摊分数。总体设计完成度 = 基本信息 20% + 课程设计（WHY/WHAT/HOW）80%；分课时设计完成度 = 各课时分课时设计填写比例的平均值；实施完成度 = 各课时实施填写比例的平均值，每课时 = 实施记录 50% + 支撑材料 50%（已上传任一文件即计满）")}>
            <i className="fas fa-info-circle mr-1" />
            {tr("完成度（填写比例，与 AI 打分无关）：总体设计 = 基本信息 20% + 课程设计（WHY/WHAT/HOW）80%；分课时设计 = 各课时填写比例的平均值；实施 = 各课时实施记录与支撑材料填写比例的平均值")}
          </span>
        </p>
      )}

      <table className="table table-bordered table-sm table-hover">
        <thead className="thead-light">
          <tr>
            <th style={{ width: "8%" }}>{tr("教师")}</th>
            {sortableTh("school", tr("学校"), { width: "12%" })}
            <th style={{ minWidth: "160px" }}>{tr("课程")}</th>
            {sortableTh("submitted", tr("是否提交"), { width: "7%" })}
            {sortableTh("general", tr("总体设计完成度"), { width: "10%" })}
            {sortableTh("lessonDesign", tr("分课时设计完成度"), { width: "10%" })}
            {sortableTh("execution", tr("实施完成度"), { width: "9%" })}
            {sortableTh("aiScore", tr("AI 设计分数"), { width: "8%" })}
            {sortableTh("aiExecutionScore", tr("AI 实施分数"), { width: "8%" })}
            <th style={{ width: "12%" }}>{tr("专家点评")}</th>
            {sortableTh("aiTokens", tr("AI 用量"), { width: "7%" })}
          </tr>
        </thead>
        <tbody>
          {!loaded && (
            <tr>
              <td colSpan={11} className="text-center text-muted small">
                {tr("加载中...")}
              </td>
            </tr>
          )}
          {loaded && visibleRows.length === 0 && (
            <tr>
              <td colSpan={11} className="text-center text-muted small">
                {tr("没有符合筛选条件的课程。")}
              </td>
            </tr>
          )}
          {visibleRows.map((r) => {
            const c = r.completion;
            // Which score's breakdown row is open: "<planId>:design" or
            // "<planId>:execution" (AI 设计分数 / AI 实施分数 columns).
            const openKind =
              expandedScore === `${r.planId}:design` ? "design" : expandedScore === `${r.planId}:execution` ? "execution" : null;
            const shown = openKind === "execution" ? r.aiExecutionScore : openKind === "design" ? r.aiScore : null;
            const scoreCell = (s, kind) =>
              s ? (
                <>
                  <button
                    type="button"
                    className="btn btn-link btn-sm p-0"
                    title={tr("查看各维度打分理由")}
                    onClick={() => setExpandedScore(openKind === kind ? null : `${r.planId}:${kind}`)}
                  >
                    <b className={scoreClass(s.totalScore)}>{s.totalScore}</b>
                    <AiBonusBadge s={s} />
                    <i className={`fas fa-chevron-${openKind === kind ? "up" : "down"} ml-1 small`} />
                  </button>
                  {s.outdatedStandard && (
                    <div>
                      <span className="badge badge-warning">{tr("旧标准 #{s.standardId}", { "s.standardId": s.standardId })}</span>
                    </div>
                  )}
                  {s.contentChanged && (
                    <div>
                      <span className="badge badge-secondary">{tr("内容已修改")}</span>
                    </div>
                  )}
                </>
              ) : (
                <span className="text-muted">{tr("未打分")}</span>
              );
            const er = r.expertReviews;
            return (
              <React.Fragment key={r.planId}>
                <tr>
                  <td className="small">{r.teacherName}</td>
                  <td className="small">{r.schoolName}</td>
                  <td>
                    <Link to={`/plans/${r.planId}`}>{r.title}</Link>
                    {r.suspended && <span className="badge badge-secondary ml-1">{tr("已停用")}</span>}
                    {r.isExcellentCase && <span className="badge badge-warning ml-1">{tr("优秀案例")}</span>}
                    <div className="small text-muted">
                      {[termLabel(r.year, r.season), tr(r.grade), tr(r.theme)].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="small">
                    {r.submitted ? <span className="badge badge-success">{tr("已提交")}</span> : <span className="badge badge-light border">{tr("草稿")}</span>}
                  </td>
                  <td className="small" title={tr("基本信息 {c.basic}% · 课程设计 {c.design}%", { "c.basic": c.basic, "c.design": c.design })}>
                    <CompletionBar pct={c.general} />
                  </td>
                  <td className="small" title={tr("{c.lessonCount} 课时", { "c.lessonCount": c.lessonCount })}>
                    <CompletionBar pct={c.lessonDesign} />
                  </td>
                  <td className="small" title={tr("{c.lessonCount} 课时", { "c.lessonCount": c.lessonCount })}>
                    <CompletionBar pct={c.execution} />
                  </td>
                  <td className="small">{scoreCell(r.aiScore, "design")}</td>
                  <td className="small">{scoreCell(r.aiExecutionScore, "execution")}</td>
                  <td className="small">
                    {er.count > 0 ? (
                      <>
                        <Link to={`/plans/${r.planId}?view=${er.scope === "implementation" ? "executionReviews" : "reviews"}`}>
                          {tr("{er.count} 条点评", { "er.count": er.count })}
                        </Link>
                        {er.averageScore !== null && <span className="ml-1">{tr("· 均分 {er.averageScore}", { "er.averageScore": er.averageScore })}</span>}
                        {er.reviewers.length > 0 && <div className="text-muted">{er.reviewers.join(tr("、"))}</div>}
                      </>
                    ) : (
                      <span className="text-muted">{tr("暂无")}</span>
                    )}
                  </td>
                  <td className="small" title={tr("{0} tokens（AI 打分/点评、关于本课程的欣欣小助手对话）", { "0": r.aiTokensUsed.toLocaleString(LOCALE) })}>
                    {formatTokens(r.aiTokensUsed)}
                  </td>
                </tr>
                {/* Same breakdown as the AI 设计/实施打分加点评 pages' expanded row -- shown
                    here rather than linking there, since that page lists
                    submitted plans only and a draft can carry a score too. */}
                {shown && (
                  <tr>
                    <td colSpan={11} className="bg-light small">
                      {shown.summary && <p className="mb-2">{shown.summary}</p>}
                      {(shown.dimensionScores || []).map((d) => (
                        <div key={d.name} className="mb-1">
                          <b>
                            {d.name}{tr("（")}{d.score}/{d.weight}
                            {d.level && `，${d.level}`}{tr("）")}
                          </b>
                          {tr("：")}{d.rationale}
                          <AiScoreItems items={d.items} />
                        </div>
                      ))}
                      <AiBonusDetail s={shown} />
                      <AiScoringNote kind={openKind} />
                      <div className="text-muted mt-2">
                        {tr("标准版本 #{s.standardId} · 打分时间", { "s.standardId": shown.standardId })} {new Date(shown.createdAt).toLocaleString(LOCALE)} ·{" "}
                        {openKind === "execution" ? (
                          <Link to="/ai-review/execution-score-review">{tr("AI 实施打分加点评")}</Link>
                        ) : (
                          <Link to="/ai-review/score-review">{tr("AI 设计打分加点评")}</Link>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default Dashboard;

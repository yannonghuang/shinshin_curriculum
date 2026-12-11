import React, { useMemo, useState } from "react";
import AuthService from "../services/auth.service";
import SchoolDataService from "../services/school.service";
import { reloadSchools, useSchools } from "../constants/school-options";
import "../curriculum.css";
import { tr } from "../i18n";

// 学校管理 (super-only): the school directory, adding one school, and
// importing schools from an Excel/CSV file -- see backend services/schools.js.
// Schools are shown everywhere else by address; this page shows all fields.

const errorText = (e) => (e.response && e.response.data && e.response.data.message) || e.message;

const emptyForm = { code: "", name: "", address: "" };

const AddSchoolForm = ({ onAdded }) => {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }

  const onChange = (e) => setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));

  const submit = (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    SchoolDataService.create(form)
      .then((res) => {
        setForm(emptyForm);
        setMessage({ ok: true, text: tr("已添加学校：{label}", { label: res.data.address || res.data.name }) });
        onAdded();
      })
      .catch((err) => setMessage({ ok: false, text: errorText(err) }))
      .finally(() => setSaving(false));
  };

  return (
    <form className="border rounded bg-light p-3 mb-3" onSubmit={submit}>
      <h6>{tr("添加学校")}</h6>
      <div className="form-row">
        <div className="form-group col-md-2">
          <label htmlFor="schoolCode">{tr("学校编号")}</label>
          <input id="schoolCode" name="code" className="form-control form-control-sm" inputMode="numeric" value={form.code} onChange={onChange} required />
        </div>
        <div className="form-group col-md-4">
          <label htmlFor="schoolName">
            {tr("学校名称")} <span className="text-muted small">{tr("（可选）")}</span>
          </label>
          <input id="schoolName" name="name" className="form-control form-control-sm" maxLength={255} value={form.name} onChange={onChange} />
        </div>
        <div className="form-group col-md-6">
          <label htmlFor="schoolAddress">{tr("地址")}</label>
          <input id="schoolAddress" name="address" className="form-control form-control-sm" maxLength={255} value={form.address} onChange={onChange} required />
        </div>
      </div>
      <div className="d-flex align-items-center">
        <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
          {saving ? tr("添加中...") : tr("添加")}
        </button>
        {message && <span className={`ml-3 small ${message.ok ? "text-success" : "text-danger"}`}>{message.text}</span>}
      </div>
    </form>
  );
};

const ImportSchoolsForm = ({ onImported }) => {
  const [file, setFile] = useState(null);
  const [fileKey, setFileKey] = useState(0);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const submit = (e) => {
    e.preventDefault();
    setImporting(true);
    setError("");
    setResult(null);
    SchoolDataService.import(file)
      .then((res) => {
        setResult(res.data);
        setFile(null);
        setFileKey((k) => k + 1);
        onImported();
      })
      .catch((err) => setError(errorText(err)))
      .finally(() => setImporting(false));
  };

  return (
    <form className="border rounded bg-light p-3 mb-3" onSubmit={submit}>
      <h6>{tr("从 Excel 批量导入")}</h6>
      <p className="small text-muted mb-2">
        {tr("上传 .xlsx 或 .csv 文件，第一个工作表需包含「学校编号」和「地址」两列，「学校名称」（或「欣欣学校名称」）列可选。已存在的学校编号会更新地址（以及填写了的名称），新的编号会新增；缺少编号或地址的行会跳过。")}
      </p>
      <div className="d-flex align-items-center flex-wrap">
        <input
          key={fileKey}
          type="file"
          accept=".xlsx,.csv"
          className="form-control-file w-auto mr-2"
          onChange={(e) => setFile(e.target.files[0] || null)}
        />
        <button type="submit" className="btn btn-primary btn-sm" disabled={!file || importing}>
          {importing ? tr("导入中...") : tr("导入")}
        </button>
      </div>
      {error && <div className="alert alert-danger small mt-2 mb-0">{error}</div>}
      {result && (
        <div className="mt-2 small">
          <div className="text-success">
            {tr("导入完成：新增 {created} 所，更新 {updated} 所，未变化 {unchanged} 所，跳过 {skipped} 行。", {
              created: result.created,
              updated: result.updated,
              unchanged: result.unchanged,
              skipped: result.skipped.length,
            })}
          </div>
          {result.skipped.length > 0 && (
            <table className="table table-sm table-bordered mt-2 mb-0">
              <thead>
                <tr>
                  <th>{tr("行号")}</th>
                  <th>{tr("学校编号")}</th>
                  <th>{tr("原因")}</th>
                </tr>
              </thead>
              <tbody>
                {result.skipped.map((s) => (
                  <tr key={s.row}>
                    <td>{s.row}</td>
                    <td>{s.code}</td>
                    <td>{tr(s.reason)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </form>
  );
};

const AdminSchools = () => {
  const schools = useSchools();
  const [keyword, setKeyword] = useState("");
  const refresh = () => reloadSchools().catch(() => {});

  const visible = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return schools;
    return schools.filter((s) => [s.code, s.name, s.address].some((f) => f != null && String(f).toLowerCase().includes(q)));
  }, [schools, keyword]);

  // Defense in depth for direct URL access -- the backend's authJwt.isSuper
  // gate on add/import is the real boundary.
  if (!AuthService.isSuper()) {
    return (
      <div className="container">
        <div className="alert alert-warning mt-3">{tr("无权限访问此页面，仅超级管理员可用。")}</div>
      </div>
    );
  }

  return (
    <div className="container">
      <h4 className="mb-3">{tr("学校管理（总数：{n}）", { n: schools.length })}</h4>
      <AddSchoolForm onAdded={refresh} />
      <ImportSchoolsForm onImported={refresh} />
      <input
        type="search"
        className="form-control form-control-sm mb-2"
        placeholder={tr("按编号、名称或地址搜索")}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      <table className="table table-sm table-bordered table-hover small">
        <thead>
          <tr>
            <th style={{ width: "6em" }}>{tr("学校编号")}</th>
            <th>{tr("学校名称")}</th>
            <th>{tr("地址")}</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((s) => (
            <tr key={s.code}>
              <td>{s.code}</td>
              <td>{s.name || "-"}</td>
              <td>{s.address || "-"}</td>
            </tr>
          ))}
          {visible.length === 0 && (
            <tr>
              <td colSpan={3} className="text-center text-muted">
                {tr("没有匹配的学校。")}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
};

export default AdminSchools;

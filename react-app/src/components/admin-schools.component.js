import React, { useMemo, useState } from "react";
import AuthService from "../services/auth.service";
import SchoolDataService from "../services/school.service";
import { reloadSchools, useSchools } from "../constants/school-options";
import "../curriculum.css";
import { tr } from "../i18n";

// 学校管理 (admins and super-admins): the school directory, adding, editing
// and importing schools from an Excel/CSV file; deleting is super-only -- see
// backend services/schools.js.
// Schools are shown everywhere else by address; this page shows all fields.

const errorText = (e) => (e.response && e.response.data && e.response.data.message) || e.message;

const emptyForm = { code: "", name: "", address: "" };

const AddSchoolForm = ({ onAdded }) => {
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }

  // Read the event now: React 16 pools synthetic events, so e.target is
  // gone by the time a functional state update runs.
  const onChange = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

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
        <div className="form-group col-md-5">
          <label htmlFor="schoolAddress">{tr("学校名称")}</label>
          <input id="schoolAddress" name="address" className="form-control form-control-sm" maxLength={255} value={form.address} onChange={onChange} required />
        </div>
        <div className="form-group col-md-5">
          <label htmlFor="schoolName">
            {tr("欣欣学校名称")} <span className="text-muted small">{tr("（可选）")}</span>
          </label>
          <input id="schoolName" name="name" className="form-control form-control-sm" maxLength={255} value={form.name} onChange={onChange} />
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
        {tr("上传 .xlsx 或 .csv 文件，第一个工作表需包含「学校编号」和「学校名称」（或「地址」）两列，「欣欣学校名称」列可选。已存在的学校编号会更新学校名称（以及填写了的欣欣学校名称），新的编号会新增；缺少学校编号或学校名称的行会跳过。")}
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

// One directory row; 编辑 turns its 学校名称 (address) / 欣欣学校名称 (name) into inputs (the code is
// fixed). 删除 is only offered to super-admins.
const SchoolRow = ({ school, canDelete, onChanged, onError }) => {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", address: "" });
  const [busy, setBusy] = useState(false);

  const startEdit = () => {
    setForm({ name: school.name || "", address: school.address || "" });
    setEditing(true);
  };

  const save = () => {
    setBusy(true);
    SchoolDataService.update(school.code, form)
      .then(() => {
        setEditing(false);
        onChanged(tr("已保存学校 {code}。", { code: school.code }));
      })
      .catch((err) => onError(errorText(err)))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    if (!window.confirm(tr("删除学校「{label}」（编号 {code}）？", { label: school.address || school.name, code: school.code }))) return;
    setBusy(true);
    SchoolDataService.delete(school.code)
      .then(() => onChanged(tr("已删除学校 {code}。", { code: school.code })))
      .catch((err) => {
        setBusy(false);
        onError(errorText(err));
      });
  };

  if (editing) {
    return (
      <tr>
        <td>{school.code}</td>
        <td>
          <input
            className="form-control form-control-sm"
            aria-label={tr("学校名称")}
            maxLength={255}
            value={form.address}
            onChange={(e) => {
              const { value } = e.target;
              setForm((f) => ({ ...f, address: value }));
            }}
          />
        </td>
        <td>
          <input
            className="form-control form-control-sm"
            aria-label={tr("欣欣学校名称")}
            placeholder={tr("（可选）")}
            maxLength={255}
            value={form.name}
            onChange={(e) => {
              const { value } = e.target;
              setForm((f) => ({ ...f, name: value }));
            }}
          />
        </td>
        <td className="text-nowrap">
          <button type="button" className="btn btn-primary btn-sm mr-1" disabled={busy || !form.address.trim()} onClick={save}>
            {tr("保存")}
          </button>
          <button type="button" className="btn btn-outline-secondary btn-sm" disabled={busy} onClick={() => setEditing(false)}>
            {tr("取消")}
          </button>
        </td>
      </tr>
    );
  }

  return (
    <tr>
      <td>{school.code}</td>
      <td>{school.address || "-"}</td>
      <td>{school.name || "-"}</td>
      <td className="text-nowrap">
        <button type="button" className="btn btn-link btn-sm p-0 mr-2" disabled={busy} onClick={startEdit}>
          {tr("编辑")}
        </button>
        {canDelete && (
          <button type="button" className="btn btn-link btn-sm p-0 text-danger" disabled={busy} onClick={remove}>
            {tr("删除")}
          </button>
        )}
      </td>
    </tr>
  );
};

const AdminSchools = () => {
  const schools = useSchools();
  const [keyword, setKeyword] = useState("");
  const [notice, setNotice] = useState(null); // { ok, text } from a row's edit/delete
  const refresh = () => reloadSchools().catch(() => {});
  const canDelete = AuthService.isSuper();

  const visible = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return schools;
    return schools.filter((s) => [s.code, s.name, s.address].some((f) => f != null && String(f).toLowerCase().includes(q)));
  }, [schools, keyword]);

  // Defense in depth for direct URL access -- the backend's authJwt.isAdmin
  // (add/edit/import) and isSuper (delete) gates are the real boundary.
  // isAdmin() is true for super-admins too.
  if (!AuthService.isAdmin()) {
    return (
      <div className="container">
        <div className="alert alert-warning mt-3">{tr("无权限访问此页面，仅管理员可用。")}</div>
      </div>
    );
  }

  const onRowChanged = (text) => {
    setNotice({ ok: true, text });
    refresh();
  };
  const onRowError = (text) => setNotice({ ok: false, text });

  return (
    <div className="container">
      <h4 className="mb-3">{tr("学校管理（总数：{n}）", { n: schools.length })}</h4>
      <AddSchoolForm onAdded={refresh} />
      <ImportSchoolsForm onImported={refresh} />
      <input
        type="search"
        className="form-control form-control-sm mb-2"
        placeholder={tr("按学校编号、学校名称或欣欣学校名称搜索")}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      {notice && (
        <div className={`alert ${notice.ok ? "alert-success" : "alert-danger"} small py-2 d-flex justify-content-between align-items-center`}>
          <span>{notice.text}</span>
          <button type="button" className="close" aria-label={tr("关闭")} onClick={() => setNotice(null)}>
            <span aria-hidden="true">&times;</span>
          </button>
        </div>
      )}
      <table className="table table-sm table-bordered table-hover small">
        <thead>
          <tr>
            <th style={{ width: "6em" }}>{tr("学校编号")}</th>
            <th>{tr("学校名称")}</th>
            <th>{tr("欣欣学校名称")}</th>
            <th style={{ width: "8em" }}>{tr("操作")}</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((s) => (
            <SchoolRow key={s.code} school={s} canDelete={canDelete} onChanged={onRowChanged} onError={onRowError} />
          ))}
          {visible.length === 0 && (
            <tr>
              <td colSpan={4} className="text-center text-muted">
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

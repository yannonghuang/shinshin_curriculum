import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import mammoth from "mammoth/mammoth.browser";

import ArtifactDataService from "../services/artifact.service";
import FolderDataService from "../services/folder.service";
import AuthService from "../services/auth.service";
import { tr, LOCALE } from "../i18n";
import { watchPreviewWindow, trackUpload, noteUploadProgress, ensureFreshSession } from "../services/session-watchdog";

// A "mini cloud file system" for one 课时's 实施记录 file space (Google-Drive-
// style: whole panel is the drop target, real user-created folders, list/icon
// views, multi-select group actions) -- see folder.model.js/folder.controller.js
// for the backend side. Deliberately NOT reused for the plan-level 课程设计文件
// panel (DesignDocPanel, in plan-detail.component.js): there's no stored file
// or folder there at all -- 下载/预览 render the plan's own online content
// into a .docx on the fly, and 上传 means "replace the online content", not
// "add a file" -- a real file browser would be solving a problem that panel
// doesn't have.
//
// Folders replace category (实施记录文件/课件PPT/图片/视频) as the browsing/
// organizing structure -- category is kept only as per-file metadata (still
// auto-inferred from extension, still used for the icon and stored on the
// artifact row) since other code (AI review prompts, bulk zip import/export)
// still reads it, but nothing here groups or sections files by it anymore.
//
// Two ways to get files/folders in, both funneled through the same
// collision-aware resolve/upload helpers (resolveFolder/uploadOneFile) so
// same-name handling is identical regardless of entry point:
//  - Drag-and-drop (handleDrop): a whole dropped OS folder is read via
//    webkitGetAsEntry/FileSystemEntry (walkEntry) -- a FileSystemDirectoryEntry
//    becomes a real folder, preserving nesting; a browser without
//    webkitGetAsEntry support falls back to flat file uploads. This is the
//    only upload path that can mix loose files and whole folders in one go --
//    no browser's click-to-browse file dialog can do that (a dialog is locked
//    into either multi-*file* mode or single-*folder* mode before it even
//    opens, never both), hence the two separate buttons below.
//  - "上传" -- a plain multi-file <input>.
//  - "上传文件夹" -- a webkitdirectory <input>: picks one folder, whose files
//    arrive flat with a webkitRelativePath ("Top/sub/a.txt") that
//    resolveRelativePath turns back into real (merged-if-existing) folders.
//    Empty subfolders aren't reported by the browser, so they're not created.
// Same-name handling (backend enforces nothing here -- it's a pure UX
// courtesy, matching a real OS's copy-conflict dialog): a folder with the same
// name as an existing sibling is merged into it (its contents uploaded into
// the existing folder, not a new "Folder (2)"); a file with the same name as
// an existing sibling prompts to replace it (declining skips just that file).

// fallbackCategory covers filetypes with no dedicated bucket (docs, etc.) --
// "实施记录文件" for the Plan lesson caller, "Word文档" for the materials
// library caller (see docCategoryLabel prop below).
const inferCategoryFromFilename = (filename, fallbackCategory = "实施记录文件") => {
  const ext = (filename || "").toLowerCase().split(".").pop();
  if (["mp4", "mov", "avi", "mkv", "webm", "flv", "wmv", "m4v"].includes(ext)) return "视频";
  if (["jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "heic"].includes(ext)) return "图片";
  if (["ppt", "pptx"].includes(ext)) return "课件PPT";
  return fallbackCategory;
};

const ARTIFACT_ICONS = { 视频: "fas fa-file-video", 图片: "fas fa-file-image", 课件PPT: "fas fa-file-powerpoint" };
const iconClassForArtifact = (artifact) => {
  const type = (artifact.type || "").toLowerCase();
  if (type === "pdf") return "fas fa-file-pdf";
  if (["doc", "docx"].includes(type)) return "fas fa-file-word";
  if (["xls", "xlsx"].includes(type)) return "fas fa-file-excel";
  return ARTIFACT_ICONS[artifact.category] || "fas fa-file";
};

// Per-file-type icon color (folder's own #e0a940 yellow, set via
// .pl-fm-folder-glyph, is the model this follows) -- extension wins over
// category so e.g. a .pdf filed under 实施记录文件 still reads as a PDF, not
// a generic document. Applied as an inline style (list view has no
// .pl-fm-icon-glyph to hook a per-type CSS class onto, and this keeps both
// views' coloring in exactly one place) rather than baking a fixed color
// into iconClassForArtifact's FontAwesome class, since the icon *shape* and
// its *color* are independent concerns.
const ARTIFACT_TYPE_COLORS = { pdf: "#e2574c", doc: "#2b579a", docx: "#2b579a", xls: "#217346", xlsx: "#217346" };
const ARTIFACT_CATEGORY_COLORS = { 视频: "#e5533c", 图片: "#00897b", 课件PPT: "#d24726" };
const iconColorForArtifact = (artifact) => {
  const type = (artifact.type || "").toLowerCase();
  return ARTIFACT_TYPE_COLORS[type] || ARTIFACT_CATEGORY_COLORS[artifact.category] || "#6c7a89";
};

const formatBytes = (bytes) => {
  if (bytes === null || bytes === undefined) return "-";
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "-";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};

// 约剩 N 分钟 for the upload status line; null until there is a rate to go on.
const formatRemaining = (seconds) => {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  if (seconds < 60) return tr("不到 1 分钟");
  if (seconds < 3600) return tr("约 {n} 分钟", { n: Math.ceil(seconds / 60) });
  const h = Math.floor(seconds / 3600);
  return tr("约 {h} 小时 {m} 分钟", { h, m: Math.ceil((seconds % 3600) / 60) });
};

// Bytes/second over the last RATE_WINDOW_MS of progress samples -- recent
// enough to follow a connection that speeds up or slows down, long enough
// not to jump with every progress event. No rate until MIN_RATE_MS of data.
const RATE_WINDOW_MS = 20 * 1000;
const MIN_RATE_MS = 3 * 1000;
const uploadRate = (samples) => {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1];
  const first = samples.find((s) => last.t - s.t <= RATE_WINDOW_MS) || samples[0];
  const ms = last.t - first.t;
  if (ms < MIN_RATE_MS) return null;
  return ((last.sent - first.sent) * 1000) / ms;
};

// The status line under the toolbar while an upload runs: overall %, bytes,
// which file, and the time left at the current rate.
const UploadStatus = ({ progress }) => {
  if (!progress) return <div className="alert alert-info py-2">{tr("上传中...")}</div>;
  const { sent, total, fileIndex, fileCount, remainingSeconds } = progress;
  const percent = total > 0 ? Math.min(100, Math.floor((sent * 100) / total)) : 0;
  const remaining = formatRemaining(remainingSeconds);
  return (
    <div className="alert alert-info py-2">
      <div className="d-flex flex-wrap justify-content-between small mb-1">
        <span>
          {tr("上传中 {percent}%（{sent} / {total}），第 {i}/{n} 个文件", {
            percent,
            sent: formatBytes(sent),
            total: formatBytes(total),
            i: Math.min(fileIndex + 1, fileCount),
            n: fileCount,
          })}
        </span>
        <span>{remaining ? tr("剩余时间：{remaining}", { remaining }) : tr("正在估算剩余时间...")}</span>
      </div>
      <div className="progress" style={{ height: 6 }}>
        <div className="progress-bar" role="progressbar" style={{ width: `${percent}%` }} aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100" />
      </div>
      <div className="small text-muted mt-1">{tr("上传期间不会因超时而退出登录；请勿关闭或刷新此页面。")}</div>
    </div>
  );
};

// Finds (to merge into) or creates the folder named `name` under
// `parentFolderId`, consulting/updating `folderCache` -- a live array the
// caller seeds from current state and this mutates in place, so collisions
// against folders created earlier in the very same batch resolve correctly
// too, not just against what the server already had.
const resolveFolder = async (name, parentFolderId, planId, lessonIndex, folderCache, folderService) => {
  const existing = folderCache.find((f) => (f.parentFolderId || null) === (parentFolderId || null) && f.name === name);
  if (existing) return existing.id;
  const created = await folderService.create(planId, { lessonIndex, parentFolderId, name });
  folderCache.push(created.data);
  return created.data.id;
};

// Uploads one file into folderId; if an existing artifact already has this
// name in that folder, confirms before replacing it in place (via the update
// endpoint, so its id/history carry over) -- declining leaves the existing
// file untouched and skips this one. Returns the created/updated artifact, or
// null if skipped. artifactCache is live-mutated the same way folderCache is.
// onProgress gets the bytes of this file sent so far.
const uploadOneFile = async (file, folderId, planId, lessonIndex, artifactCache, artifactService, docCategoryLabel, onProgress) => {
  const onUploadProgress = (e) => onProgress(Math.min(e.loaded || 0, file.size));
  const existing = artifactCache.find((a) => (a.folderId || null) === (folderId || null) && a.attachmentName === file.name);
  if (existing) {
    if (!window.confirm(tr("\"{file.name}\" 已存在，是否替换？", { "file.name": file.name }))) return null;
    const formData = new FormData();
    formData.append("file", file);
    await ensureFreshSession();
    await artifactService.update(existing.id, formData, onUploadProgress);
    const updated = { ...existing, attachmentSize: file.size, type: (file.name.split(".").pop() || "").toLowerCase() };
    artifactCache[artifactCache.indexOf(existing)] = updated;
    return updated;
  }
  const formData = new FormData();
  formData.append("description", "");
  formData.append("category", inferCategoryFromFilename(file.name, docCategoryLabel));
  formData.append("lessonIndex", lessonIndex);
  if (folderId) formData.append("folderId", folderId);
  formData.append("file", file);
  await ensureFreshSession();
  const resp = await artifactService.create(planId, formData, onUploadProgress);
  const created = Array.isArray(resp.data) ? resp.data[0] : resp.data;
  artifactCache.push(created);
  return created;
};

// Walks one dropped FileSystemEntry, resolving (merging into, if a same-name
// sibling exists) a real folder for every FileSystemDirectoryEntry (nested
// ones recursively, preserving structure) and collecting { file, folderId }
// pairs for every FileSystemFileEntry -- out is populated in place so a whole
// multi-item drop shares one array.
const readEntryFile = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
const readAllDirectoryEntries = async (reader) => {
  let all = [];
  let batch;
  do {
    // Directory readers are stateful/sequential by spec; readEntries must be
    // awaited one call at a time (it doesn't return everything in one call
    // for large directories).
    // eslint-disable-next-line no-await-in-loop
    batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    all = all.concat(batch);
  } while (batch.length > 0);
  return all;
};
const walkEntry = async (entry, parentFolderId, planId, lessonIndex, folderCache, out, folderService) => {
  if (!entry) return;
  if (entry.isFile) {
    const file = await readEntryFile(entry);
    out.push({ file, folderId: parentFolderId });
    return;
  }
  if (entry.isDirectory) {
    const newFolderId = await resolveFolder(entry.name, parentFolderId, planId, lessonIndex, folderCache, folderService);
    const children = await readAllDirectoryEntries(entry.createReader());
    // Each child folder's own creation depends on its parent already
    // existing, so this can't run in parallel across the tree.
    for (const child of children) {
      // eslint-disable-next-line no-await-in-loop
      await walkEntry(child, newFolderId, planId, lessonIndex, folderCache, out, folderService);
    }
  }
};

// For a "上传文件夹" pick: resolves every directory segment of a file's
// webkitRelativePath (all but the last, which is the filename) under
// parentFolderId, creating/merging folders through resolveFolder so the
// shared folderCache keeps siblings from being created twice.
const resolveRelativePath = async (relativePath, parentFolderId, planId, lessonIndex, folderCache, folderService) => {
  const dirs = (relativePath || "").split("/").filter(Boolean).slice(0, -1);
  let folderId = parentFolderId;
  for (const name of dirs) {
    // eslint-disable-next-line no-await-in-loop
    folderId = await resolveFolder(name, folderId, planId, lessonIndex, folderCache, folderService);
  }
  return folderId;
};

// Image thumbnail for a file space whose download route requires auth (an
// <img src> can't send the x-access-token header): fetches the bytes
// through artifactService.download and shows them from a blob: URL.
const AuthedImageThumb = ({ artifact, artifactService, fallbackClassName, fallbackColor }) => {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let blobUrl = null;
    let cancelled = false;
    artifactService
      .download(artifact.id)
      .then((resp) => {
        if (cancelled) return;
        blobUrl = window.URL.createObjectURL(new Blob([resp.data], { type: artifact.attachmentMime || "image/*" }));
        setSrc(blobUrl);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      if (blobUrl) window.URL.revokeObjectURL(blobUrl);
    };
  }, [artifact.id, artifact.attachmentMime, artifactService]);
  if (failed || !src) return <i className={`${fallbackClassName} pl-fm-icon-glyph`} style={{ color: fallbackColor }}></i>;
  return <img className="pl-fm-thumb" src={src} alt={artifact.attachmentName} />;
};

// canDownload gates selection/preview/download only -- upload, move, folder
// creation, and delete stay canEdit-only (owner-only). Defaults to canEdit so
// any other caller that doesn't pass it explicitly keeps the old behavior.
//
// folderService/artifactService/docCategoryLabel/downloadUrlBase let this
// same component serve a second owner key beyond Plan lessons -- the
// materials-library.component.js caller passes topicId as `planId`, null as
// `lessonIndex`, and the material-*-service.js pair instead of the defaults
// (see material-folder.service.js/material-artifact.service.js, which mirror
// FolderDataService/ArtifactDataService's method shapes 1:1).
//
// downloadRequiresAuth: the space's download route is NOT public (项目管理,
// see project.routes.js), so image thumbnails are fetched with the auth
// header (AuthedImageThumb) and videos show the plain file glyph.
const LessonFileManager = ({
  planId,
  lessonIndex,
  canEdit,
  canDownload = canEdit,
  folderService = FolderDataService,
  artifactService = ArtifactDataService,
  docCategoryLabel = "实施记录文件",
  downloadUrlBase = "/api/artifacts",
  downloadRequiresAuth = false,
  // Name for a folder-containing selection's zip; defaults by lessonIndex.
  zipFileName,
  // Called after an upload or delete changes this space's files -- the Plan
  // caller uses it to refresh 实施完成度, which counts 支撑材料 per 课时.
  onFilesChange,
}) => {
  const [folders, setFolders] = useState([]);
  const [artifacts, setArtifacts] = useState([]);
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [viewMode, setViewMode] = useState("list");
  const [selectedFolderIds, setSelectedFolderIds] = useState(new Set());
  const [selectedArtifactIds, setSelectedArtifactIds] = useState(new Set());
  const [isDragOver, setIsDragOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [message, setMessage] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const [isRenamingFolder, setIsRenamingFolder] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveDialogFolderId, setMoveDialogFolderId] = useState(null); // picker's own current folder
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);

  // Closing or reloading the tab would cut the upload off. Not when the
  // session has ended (user already cleared): that redirect must go through.
  useEffect(() => {
    if (!isUploading) return undefined;
    const handleBeforeUnload = (e) => {
      if (!AuthService.getCurrentUser()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isUploading]);
  // webkitdirectory/directory are non-standard attributes React won't
  // reliably pass through as props, so they're set on the DOM node directly.
  const setFolderInput = useCallback((node) => {
    folderInputRef.current = node;
    if (node) {
      node.setAttribute("webkitdirectory", "");
      node.setAttribute("directory", "");
    }
  }, []);

  // download is a public (no-auth) GET route (artifact.routes.js /
  // material-artifact.routes.js alike), so this can be used directly as an
  // <img>/<video> src or a window.open target -- no need to fetch-as-blob
  // first the way the old inline preview did.
  const artifactUrl = (id) => `${downloadUrlBase}/${id}/download`;

  const refreshFolders = useCallback(async () => {
    try {
      const resp = await folderService.getByPlan(planId, lessonIndex);
      setFolders(Array.isArray(resp.data) ? resp.data : []);
    } catch (e) {
      console.log(e);
      setMessage(tr("加载文件夹列表失败。"));
    }
  }, [planId, lessonIndex, folderService]);

  const refreshArtifacts = useCallback(async () => {
    try {
      const resp = await artifactService.getByPlan(planId, lessonIndex);
      const list = Array.isArray(resp.data) ? resp.data : resp.data.rows || resp.data.artifacts || [];
      setArtifacts(list);
    } catch (e) {
      console.log(e);
      setMessage(tr("加载附件列表失败。"));
    }
  }, [planId, lessonIndex, artifactService]);

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshFolders(), refreshArtifacts()]);
  }, [refreshFolders, refreshArtifacts]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  // If the folder currently open (or being used as the move-dialog target)
  // was deleted out from under us (e.g. by another tab), fall back to root
  // rather than showing a folder that no longer exists.
  useEffect(() => {
    if (currentFolderId && folders.length > 0 && !folders.some((f) => f.id === currentFolderId)) {
      setCurrentFolderId(null);
    }
  }, [folders, currentFolderId]);

  const clearSelection = () => {
    setSelectedFolderIds(new Set());
    setSelectedArtifactIds(new Set());
  };

  // References childFolders/childArtifacts (defined below via useMemo) --
  // safe despite the declaration order, since this closure isn't invoked
  // until a later click, well after the render that defines them has
  // finished running.
  const selectAll = () => {
    setSelectedFolderIds(new Set(childFolders.map((f) => f.id)));
    setSelectedArtifactIds(new Set(childArtifacts.map((a) => a.id)));
  };

  const enterFolder = (id) => {
    setCurrentFolderId(id);
    clearSelection();
  };

  const breadcrumb = useMemo(() => {
    const chain = [];
    let cursor = currentFolderId;
    const byId = new Map(folders.map((f) => [f.id, f]));
    while (cursor) {
      const f = byId.get(cursor);
      if (!f) break;
      chain.unshift(f);
      cursor = f.parentFolderId;
    }
    return chain;
  }, [folders, currentFolderId]);

  const childFolders = useMemo(
    () => folders.filter((f) => (f.parentFolderId || null) === (currentFolderId || null)),
    [folders, currentFolderId]
  );
  const childArtifacts = useMemo(
    () => artifacts.filter((a) => (a.folderId || null) === (currentFolderId || null)),
    [artifacts, currentFolderId]
  );

  // Drives the header checkbox replacing the old standalone "全选" button --
  // checked once every item in the current folder is selected, and toggles
  // between selectAll/clearSelection rather than only ever selecting.
  const allSelected =
    childFolders.length + childArtifacts.length > 0 &&
    selectedFolderIds.size === childFolders.length &&
    selectedArtifactIds.size === childArtifacts.length;
  const toggleSelectAll = () => {
    if (allSelected) clearSelection();
    else selectAll();
  };

  const toggleFolderSelection = (id) => {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleArtifactSelection = (id) => {
    setSelectedArtifactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectionCount = selectedFolderIds.size + selectedArtifactIds.size;

  // Shared tail end of every upload path: takes { file, folderId } pairs
  // already resolved to their target folders and uploads each one through
  // uploadOneFile's same-name-replace-or-skip prompt.
  const uploadResolvedFiles = async (toUpload) => {
    if (toUpload.length === 0) return;
    setIsUploading(true);
    const total = toUpload.reduce((sum, { file }) => sum + (file.size || 0), 0);
    const fileCount = toUpload.length;
    let done = 0; // bytes of the files already finished (or skipped)
    const samples = [{ t: Date.now(), sent: 0 }];
    let lastShown = 0;
    const show = (fileIndex, sent, force) => {
      const now = Date.now();
      const last = samples[samples.length - 1];
      if (sent > last.sent) samples.push({ t: now, sent });
      while (samples.length > 2 && now - samples[1].t > RATE_WINDOW_MS) samples.shift();
      if (!force && now - lastShown < 500) return;
      lastShown = now;
      const rate = uploadRate(samples);
      setUploadProgress({ sent, total, fileIndex, fileCount, remainingSeconds: rate ? (total - sent) / rate : null });
    };
    show(0, 0, true);
    // Keeps the session alive for as long as this runs (session-watchdog.js).
    const endUpload = trackUpload();
    const artifactCache = [...artifacts];
    let uploadedCount = 0;
    try {
      for (let i = 0; i < toUpload.length; i += 1) {
        const { file, folderId } = toUpload[i];
        const before = done;
        const onProgress = (loaded) => {
          noteUploadProgress();
          show(i, before + loaded);
        };
        // Sequential upload mirrors the existing progress-%-per-file
        // behavior; parallel uploads would need their own progress-
        // aggregation logic for no real benefit at the file counts this
        // panel sees, and would make the replace-confirm prompts pop up out
        // of order.
        // eslint-disable-next-line no-await-in-loop
        const result = await uploadOneFile(file, folderId, planId, lessonIndex, artifactCache, artifactService, docCategoryLabel, onProgress);
        if (result) uploadedCount += 1;
        done += file.size || 0;
        show(i + 1, done, true);
      }
      setMessage(
        uploadedCount === toUpload.length
          ? tr("已上传 {uploadedCount} 个文件。", { uploadedCount })
          : tr("已上传 {uploadedCount} 个文件，跳过 {1} 个。", { uploadedCount, "1": toUpload.length - uploadedCount })
      );
    } catch (err) {
      setMessage(err?.response?.data?.message || tr("上传失败。"));
    } finally {
      endUpload();
      setIsUploading(false);
      setTimeout(() => setUploadProgress(null), 600);
      await refreshAll();
      if (onFilesChange) onFilesChange();
    }
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setIsDragOver(false);
    if (!canEdit || isUploading) return;
    setMessage("");

    const items = e.dataTransfer && e.dataTransfer.items;
    // webkitGetAsEntry() existing doesn't guarantee it returns something --
    // e.g. a File constructed in JS rather than dragged from the OS resolves
    // to null even in a browser that supports the method -- so the real
    // fallback condition is "did we get zero usable entries", not just
    // "is the method missing".
    const entries = items
      ? Array.from(items)
          .map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))
          .filter(Boolean)
      : [];

    if (entries.length > 0) {
      try {
        const toUpload = [];
        const folderCache = [...folders];
        // Each top-level dropped item can itself create folders the next one
        // might nest into if they share a name (unlikely, but sequential
        // keeps behavior predictable and avoids duplicate-folder races
        // either way).
        for (const entry of entries) {
          // eslint-disable-next-line no-await-in-loop
          await walkEntry(entry, currentFolderId, planId, lessonIndex, folderCache, toUpload, folderService);
        }
        await uploadResolvedFiles(toUpload);
      } catch (err) {
        console.log(err);
        setMessage(tr("上传失败。"));
        await refreshAll();
      }
      return;
    }

    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    await uploadResolvedFiles(files.map((file) => ({ file, folderId: currentFolderId })));
  };

  const handleFileInputChange = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = ""; // allow re-picking the same file(s) again later
    await uploadResolvedFiles(files.map((file) => ({ file, folderId: currentFolderId })));
  };

  const handleFolderInputChange = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0 || isUploading) return;
    setMessage("");
    try {
      const folderCache = [...folders];
      const toUpload = [];
      // Sequential: a file's folders may be created by the file before it.
      for (const file of files) {
        // eslint-disable-next-line no-await-in-loop
        const folderId = await resolveRelativePath(
          file.webkitRelativePath || file.name,
          currentFolderId,
          planId,
          lessonIndex,
          folderCache,
          folderService
        );
        toUpload.push({ file, folderId });
      }
      await uploadResolvedFiles(toUpload);
    } catch (err) {
      console.log(err);
      setMessage(err?.response?.data?.message || tr("上传失败。"));
      await refreshAll();
    }
  };

  const startCreateFolder = () => {
    setIsCreatingFolder(true);
    setNewFolderName("");
  };
  const submitCreateFolder = async (e) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) {
      setIsCreatingFolder(false);
      return;
    }
    try {
      await folderService.create(planId, { lessonIndex, parentFolderId: currentFolderId, name });
      setIsCreatingFolder(false);
      setNewFolderName("");
      refreshFolders();
    } catch (err) {
      setMessage(err?.response?.data?.message || tr("新建文件夹失败。"));
    }
  };

  const startRenameFolder = (folder) => {
    if (!folder) return;
    setRenamingFolderId(folder.id);
    setRenameFolderName(folder.name);
  };
  const cancelRenameFolder = () => {
    setRenamingFolderId(null);
    setRenameFolderName("");
  };
  const submitRenameFolder = async (folderId) => {
    if (isRenamingFolder) return; // already saving (Enter's onSubmit, then the input's own onBlur)
    const name = renameFolderName.trim();
    if (!name) {
      cancelRenameFolder();
      return;
    }
    setIsRenamingFolder(true);
    try {
      await folderService.update(folderId, { name });
      cancelRenameFolder();
      await refreshFolders();
    } catch (err) {
      setMessage(err?.response?.data?.message || tr("重命名失败。"));
    } finally {
      setIsRenamingFolder(false);
    }
  };

  // Preview opens in a new window/tab rather than inline. Can't just
  // window.open() the download URL directly -- the backend's download route
  // uses Express's res.download(), which sets Content-Disposition: attachment,
  // so the browser would silently save the file instead of ever loading it as
  // a page. Instead this fetches the bytes as a blob (same call the old inline
  // preview used) and either navigates the new window to a blob: URL --
  // browsers render an unadorned blob by its declared type (image/pdf/video/
  // audio), no attachment header involved -- or, for .docx, converts it to
  // HTML first (mammoth) and writes that directly. A window not opened until
  // after the fetch would get treated as an unrequested popup by most
  // blockers, so the blank window opens synchronously in the click handler,
  // before any await, and is only ever navigated/written into afterward.
  // No "noopener" here (unlike most window.open calls) -- this window is
  // ours, opened blank and never pointed at any third-party URL, so the
  // classic reverse-tabnabbing risk noopener guards against doesn't apply;
  // dropping it is also what lets the opener still navigate the popup to a
  // blob: URL it created -- confirmed noopener severs that relationship
  // (the popup silently stays blank otherwise).
  const openPreview = async (artifact) => {
    const ext = (artifact.attachmentName || "").toLowerCase().split(".").pop();
    const mime = artifact.attachmentMime || "application/octet-stream";
    const isDocx = ext === "docx" || mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    const win = watchPreviewWindow(window.open("", "_blank"));
    if (win) win.document.write("<title>" + tr("预览：") + artifact.attachmentName + "</title><body>" + tr("预览加载中...") + "</body>");
    try {
      const resp = await artifactService.download(artifact.id);
      if (isDocx) {
        const result = await mammoth.convertToHtml({ arrayBuffer: resp.data });
        if (win) {
          win.document.open();
          win.document.write(
            `<!doctype html><html><head><meta charset="utf-8"><title>${tr("预览：")}${artifact.attachmentName}</title>` +
              `<style>body{max-width:800px;margin:24px auto;padding:0 16px;font-family:sans-serif;line-height:1.6;}</style>` +
              `</head><body>${result.value || tr("<p>文档内容为空。</p>")}</body></html>`
          );
          win.document.close();
        }
      } else {
        const blobUrl = window.URL.createObjectURL(new Blob([resp.data], { type: mime }));
        if (win) win.location.replace(blobUrl);
      }
    } catch (e) {
      console.log(e);
      setMessage(tr("预览失败。若为 .doc 文件，请使用下载。"));
      if (win) win.close();
    }
  };

  const downloadArtifact = async (artifact) => {
    try {
      const resp = await artifactService.download(artifact.id);
      const url = window.URL.createObjectURL(new Blob([resp.data], { type: artifact.attachmentMime || "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", artifact.attachmentName || `artifact-${artifact.id}`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      console.log(e);
      setMessage(tr("下载失败。"));
    }
  };

  // A selection containing any folder is packaged server-side into a single
  // zip (folders staged recursively, preserving their subfolder structure and
  // descendant files, alongside the selected top-level files) -- see
  // artifact.controller.js#downloadSelection. A file-only selection keeps the
  // simpler direct-download-per-file behavior below, unchanged.
  const downloadSelectedAsZip = async () => {
    try {
      const resp = await artifactService.downloadSelection(planId, {
        lessonIndex,
        artifactIds: Array.from(selectedArtifactIds),
        folderIds: Array.from(selectedFolderIds),
      });
      const url = window.URL.createObjectURL(new Blob([resp.data], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute(
        "download",
        zipFileName || (lessonIndex ? tr("课时{lessonIndex}-支撑材料.zip", { lessonIndex }) : tr("材料.zip"))
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (e) {
      console.log(e);
      setMessage(tr("打包下载失败。"));
    }
  };

  const downloadSelected = async () => {
    if (selectedFolderIds.size > 0) {
      await downloadSelectedAsZip();
      return;
    }
    const items = childArtifacts.filter((a) => selectedArtifactIds.has(a.id));
    // Triggering several simultaneous browser downloads at once is what gets
    // them blocked as a popup flood; one at a time is deliberate.
    for (const artifact of items) {
      // eslint-disable-next-line no-await-in-loop
      await downloadArtifact(artifact);
    }
  };

  const deleteSelected = async () => {
    if (selectionCount === 0) return;
    const ok = window.confirm(
      tr("此操作将永久删除已选择的 {selectionCount} 项{1}，且无法撤销。确定继续吗？", { selectionCount, "1": selectedFolderIds.size > 0 ? tr("（含文件夹内的所有内容）") : "" })
    );
    if (!ok) return;
    setIsDeleting(true);
    try {
      // Matches the existing one-request-at-a-time delete pattern used
      // elsewhere in this app.
      for (const id of selectedArtifactIds) {
        // eslint-disable-next-line no-await-in-loop
        await artifactService.delete(id, true);
      }
      for (const id of selectedFolderIds) {
        // eslint-disable-next-line no-await-in-loop
        await folderService.delete(id, true);
      }
      setMessage(tr("删除成功。"));
      clearSelection();
      await refreshAll();
      if (onFilesChange) onFilesChange();
    } catch (err) {
      setMessage(err?.response?.data?.message || tr("删除失败。"));
    } finally {
      setIsDeleting(false);
    }
  };

  const openMoveDialog = () => {
    setMoveDialogFolderId(null);
    setMoveDialogOpen(true);
  };
  const confirmMove = async () => {
    const target = moveDialogFolderId;
    try {
      for (const id of selectedArtifactIds) {
        const formData = new FormData();
        formData.append("folderId", target === null ? "root" : target);
        // eslint-disable-next-line no-await-in-loop
        await artifactService.update(id, formData);
      }
      for (const id of selectedFolderIds) {
        // eslint-disable-next-line no-await-in-loop
        await folderService.update(id, { parentFolderId: target });
      }
      setMoveDialogOpen(false);
      clearSelection();
      refreshAll();
    } catch (err) {
      setMessage(err?.response?.data?.message || tr("移动失败。"));
    }
  };

  const onlyOneFileSelected = selectionCount === 1 && selectedArtifactIds.size === 1;
  const onlyOneFolderSelected = selectionCount === 1 && selectedFolderIds.size === 1;

  const renderItemCheckbox = (checked, onChange) => (
    <input type="checkbox" className="pl-fm-checkbox" checked={checked} onChange={onChange} onClick={(e) => e.stopPropagation()} />
  );

  // Icon-view "nail view" thumbnail: an actual <img>/<video> for photos/
  // videos (loaded straight from the public download URL) instead of a
  // generic file-type glyph -- everything else still gets the glyph.
  const renderIconGlyphOrThumb = (artifact) => {
    if (downloadRequiresAuth) {
      if (artifact.category === "图片") {
        return (
          <AuthedImageThumb
            artifact={artifact}
            artifactService={artifactService}
            fallbackClassName={iconClassForArtifact(artifact)}
            fallbackColor={iconColorForArtifact(artifact)}
          />
        );
      }
      return <i className={`${iconClassForArtifact(artifact)} pl-fm-icon-glyph`} style={{ color: iconColorForArtifact(artifact) }}></i>;
    }
    if (artifact.category === "图片") {
      return <img className="pl-fm-thumb" src={artifactUrl(artifact.id)} alt={artifact.attachmentName} loading="lazy" />;
    }
    if (artifact.category === "视频") {
      // No controls/autoplay -- muted+preload=metadata just gets the browser
      // to paint the first frame as a static-looking thumbnail without
      // fetching the whole file.
      return <video className="pl-fm-thumb" src={artifactUrl(artifact.id)} muted preload="metadata" />;
    }
    return <i className={`${iconClassForArtifact(artifact)} pl-fm-icon-glyph`} style={{ color: iconColorForArtifact(artifact) }}></i>;
  };

  // hasExtractedContent is computed server-side, live off knowledge_chunks
  // (see material-artifact.controller.js#findByTopic) -- only ever present
  // on materials-library artifacts, so this is undefined (and the warning
  // never shows) for the plan/lesson Artifact model this same component also
  // renders for 支撑材料. `=== false` (not falsy) so a plain Artifact row's
  // undefined value, and a materials artifact still mid-ingestion right
  // after upload, both render nothing rather than a false alarm.
  const EXTRACTION_WARNING_TITLE =
    tr("未能从该文件提取到可用于知识库/知识卡片的文本内容——可能是扫描件、没有文字层，或提取仍在后台处理中，可稍后刷新页面重试。");
  const renderExtractionWarning = (artifact) =>
    artifact.hasExtractedContent === false ? (
      <i className="fas fa-exclamation-triangle ml-1" style={{ color: "var(--pl-warn)" }} title={EXTRACTION_WARNING_TITLE}></i>
    ) : null;

  // While renamingFolderId === folder.id, the name itself becomes an inline
  // text input (same shape as isCreatingFolder's "新建文件夹" form) -- Enter/
  // blur saves, Escape cancels. The row's own onClick (navigate into the
  // folder) is suppressed for the duration so clicking into the input
  // doesn't also enter the folder.
  const renderFolderName = (folder) => {
    if (renamingFolderId !== folder.id) return folder.name;
    return (
      <form
        className="d-inline-flex align-items-center"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          submitRenameFolder(folder.id);
        }}
      >
        <input
          className="form-control form-control-sm d-inline-block"
          style={{ width: "160px" }}
          autoFocus
          disabled={isRenamingFolder}
          value={renameFolderName}
          onChange={(e) => setRenameFolderName(e.target.value)}
          onBlur={() => submitRenameFolder(folder.id)}
          onKeyDown={(e) => {
            if (e.key === "Escape") cancelRenameFolder();
          }}
        />
        {isRenamingFolder && <span className="spinner-border spinner-border-sm ml-2" role="status"></span>}
      </form>
    );
  };

  const renderFolderRow = (folder, isIcon) => {
    const checked = selectedFolderIds.has(folder.id);
    const isRenamingThis = renamingFolderId === folder.id;
    const onNameClick = () => {
      if (!isRenamingThis) enterFolder(folder.id);
    };

    if (isIcon) {
      return (
        <div key={`folder-${folder.id}`} className={`pl-fm-icon-item ${checked ? "is-selected" : ""}`} onClick={onNameClick}>
          {canDownload && renderItemCheckbox(checked, () => toggleFolderSelection(folder.id))}
          <i className="fas fa-folder pl-fm-icon-glyph pl-fm-folder-glyph"></i>
          <div className="pl-fm-icon-name">{renderFolderName(folder)}</div>
        </div>
      );
    }
    return (
      <tr key={`folder-${folder.id}`} className={checked ? "is-selected" : ""}>
        <td>{canDownload && renderItemCheckbox(checked, () => toggleFolderSelection(folder.id))}</td>
        <td className="pl-fm-name-cell" onClick={onNameClick}>
          <i className="fas fa-folder pl-fm-folder-glyph mr-2"></i>
          {renderFolderName(folder)}
        </td>
        <td>{tr("文件夹")}</td>
        <td>-</td>
        <td>{folder.updatedAt ? new Date(folder.updatedAt).toLocaleString(LOCALE) : "-"}</td>
      </tr>
    );
  };

  const renderArtifactRow = (artifact, isIcon) => {
    const checked = selectedArtifactIds.has(artifact.id);
    if (isIcon) {
      return (
        <div key={`file-${artifact.id}`} className={`pl-fm-icon-item ${checked ? "is-selected" : ""}`} onClick={() => openPreview(artifact)}>
          {canDownload && renderItemCheckbox(checked, () => toggleArtifactSelection(artifact.id))}
          {renderIconGlyphOrThumb(artifact)}
          <div className="pl-fm-icon-name" title={artifact.attachmentName}>
            {artifact.attachmentName}
            {renderExtractionWarning(artifact)}
          </div>
        </div>
      );
    }
    return (
      <tr key={`file-${artifact.id}`} className={checked ? "is-selected" : ""}>
        <td>{canDownload && renderItemCheckbox(checked, () => toggleArtifactSelection(artifact.id))}</td>
        <td className="pl-fm-name-cell" onClick={() => openPreview(artifact)} title={artifact.attachmentName}>
          <i className={`${iconClassForArtifact(artifact)} mr-2`} style={{ color: iconColorForArtifact(artifact) }}></i>
          {artifact.attachmentName}
          {renderExtractionWarning(artifact)}
        </td>
        <td>{artifact.type}</td>
        <td>{formatBytes(artifact.attachmentSize)}</td>
        <td>{artifact.createdAt ? new Date(artifact.createdAt).toLocaleString(LOCALE) : "-"}</td>
      </tr>
    );
  };

  // Folder picker used by the "移动到..." dialog -- its own independent
  // navigation state (moveDialogFolderId), separate from the main view's
  // currentFolderId, so browsing to pick a destination doesn't disturb where
  // the user actually is.
  const moveDialogChildFolders = folders.filter((f) => (f.parentFolderId || null) === (moveDialogFolderId || null) && !selectedFolderIds.has(f.id));
  const moveDialogBreadcrumb = (() => {
    const chain = [];
    let cursor = moveDialogFolderId;
    const byId = new Map(folders.map((f) => [f.id, f]));
    while (cursor) {
      const f = byId.get(cursor);
      if (!f) break;
      chain.unshift(f);
      cursor = f.parentFolderId;
    }
    return chain;
  })();

  return (
    <div>
      <div
        className={`pl-fm ${isDragOver ? "is-dragover" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (canEdit && !isUploading) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
      >
        <div className="pl-fm-toolbar">
          <div className="pl-fm-breadcrumb">
            <button type="button" className="btn btn-link p-0" onClick={() => enterFolder(null)}>
              {tr("根目录")}
            </button>
            {breadcrumb.map((f) => (
              <React.Fragment key={f.id}>
                <span className="mx-1">/</span>
                <button type="button" className="btn btn-link p-0" onClick={() => enterFolder(f.id)}>
                  {f.name}
                </button>
              </React.Fragment>
            ))}
          </div>
          <div className="pl-fm-toolbar-actions">
            {canEdit && (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary mr-2"
                  onClick={() => fileInputRef.current && fileInputRef.current.click()}
                >
                  <i className="fas fa-upload mr-1"></i>{tr("上传")}
                </button>
                <input ref={fileInputRef} type="file" multiple className="d-none" onChange={handleFileInputChange} />
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary mr-2"
                  disabled={isUploading}
                  onClick={() => folderInputRef.current && folderInputRef.current.click()}
                >
                  <i className="fas fa-folder-open mr-1"></i>{tr("上传文件夹")}
                </button>
                <input ref={setFolderInput} type="file" multiple className="d-none" onChange={handleFolderInputChange} />
              </>
            )}
            {canEdit && !isCreatingFolder && (
              <button type="button" className="btn btn-sm btn-outline-secondary mr-2" onClick={startCreateFolder}>
                <i className="fas fa-folder-plus mr-1"></i>{tr("新建文件夹")}
              </button>
            )}
            <div className="btn-group btn-group-sm" role="group">
              <button
                type="button"
                className={`btn btn-outline-secondary ${viewMode === "list" ? "active" : ""}`}
                onClick={() => setViewMode("list")}
                title={tr("列表视图")}
              >
                <i className="fas fa-list"></i>
              </button>
              <button
                type="button"
                className={`btn btn-outline-secondary ${viewMode === "icon" ? "active" : ""}`}
                onClick={() => setViewMode("icon")}
                title={tr("图标视图")}
              >
                <i className="fas fa-th-large"></i>
              </button>
            </div>
          </div>
        </div>

        {isCreatingFolder && (
          <form onSubmit={submitCreateFolder} className="pl-fm-new-folder-form">
            <i className="fas fa-folder pl-fm-folder-glyph mr-2"></i>
            <input
              className="form-control form-control-sm d-inline-block"
              style={{ width: "240px" }}
              autoFocus
              placeholder={tr("文件夹名称")}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={submitCreateFolder}
            />
          </form>
        )}

        {selectionCount > 0 && (
          <div className="pl-fm-selection-bar">
            <span>{tr("已选择 {selectionCount} 项", { selectionCount })}</span>
            {onlyOneFileSelected && (
              <button
                type="button"
                className="btn btn-sm btn-link"
                onClick={() => openPreview(childArtifacts.find((a) => selectedArtifactIds.has(a.id)))}
              >
                {tr("预览")}
              </button>
            )}
            {selectionCount > 0 && (
              <button type="button" className="btn btn-sm btn-link" onClick={downloadSelected}>
                {tr("下载")}
              </button>
            )}
            {canEdit && onlyOneFolderSelected && (
              <button
                type="button"
                className="btn btn-sm btn-link"
                disabled={renamingFolderId != null}
                onClick={() => startRenameFolder(childFolders.find((f) => selectedFolderIds.has(f.id)))}
              >
                {tr("重命名")}
              </button>
            )}
            {canEdit && (
              <button type="button" className="btn btn-sm btn-link" disabled={isDeleting} onClick={openMoveDialog}>
                {tr("移动到...")}
              </button>
            )}
            {canEdit && (
              <button type="button" className="btn btn-sm btn-link text-danger" disabled={isDeleting} onClick={deleteSelected}>
                {isDeleting && <span className="spinner-border spinner-border-sm mr-1" role="status"></span>}
                {tr("删除")}
              </button>
            )}
          </div>
        )}

        {message && <div className="alert alert-info py-2">{message}</div>}
        {isUploading && <UploadStatus progress={uploadProgress} />}

        {childFolders.length === 0 && childArtifacts.length === 0 ? (
          <div className="pl-fm-empty">
            {canEdit ? tr("此文件夹为空 -- 将文件或文件夹拖拽到此处，或点击上方“上传”") : tr("此文件夹为空")}
          </div>
        ) : viewMode === "list" ? (
          <table className="table table-sm table-hover pl-fm-table">
            <thead>
              <tr>
                <th style={{ width: "32px" }}>
                  {canDownload && (childFolders.length > 0 || childArtifacts.length > 0) && renderItemCheckbox(allSelected, toggleSelectAll)}
                </th>
                <th>{tr("名称")}</th>
                <th style={{ width: "100px" }}>{tr("类型")}</th>
                <th style={{ width: "100px" }}>{tr("大小")}</th>
                <th style={{ width: "180px" }}>{tr("修改时间")}</th>
              </tr>
            </thead>
            <tbody>
              {childFolders.map((f) => renderFolderRow(f, false))}
              {childArtifacts.map((a) => renderArtifactRow(a, false))}
            </tbody>
          </table>
        ) : (
          <div className="pl-fm-icon-grid">
            {childFolders.map((f) => renderFolderRow(f, true))}
            {childArtifacts.map((a) => renderArtifactRow(a, true))}
          </div>
        )}
      </div>

      {moveDialogOpen && (
        <div className="pl-fm-modal-backdrop" onClick={() => setMoveDialogOpen(false)}>
          <div className="pl-fm-modal" onClick={(e) => e.stopPropagation()}>
            <h6>{tr("移动到...")}</h6>
            <div className="pl-fm-breadcrumb mb-2">
              <button type="button" className="btn btn-link p-0" onClick={() => setMoveDialogFolderId(null)}>
                {tr("根目录")}
              </button>
              {moveDialogBreadcrumb.map((f) => (
                <React.Fragment key={f.id}>
                  <span className="mx-1">/</span>
                  <button type="button" className="btn btn-link p-0" onClick={() => setMoveDialogFolderId(f.id)}>
                    {f.name}
                  </button>
                </React.Fragment>
              ))}
            </div>
            <div className="pl-fm-modal-list">
              {moveDialogChildFolders.length === 0 && <div className="pl-empty">{tr("（此文件夹下没有子文件夹）")}</div>}
              {moveDialogChildFolders.map((f) => (
                <div key={f.id} className="pl-fm-modal-row" onClick={() => setMoveDialogFolderId(f.id)}>
                  <i className="fas fa-folder pl-fm-folder-glyph mr-2"></i>
                  {f.name}
                </div>
              ))}
            </div>
            <div className="d-flex justify-content-end mt-3">
              <button type="button" className="btn btn-secondary btn-sm mr-2" onClick={() => setMoveDialogOpen(false)}>
                {tr("取消")}
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={confirmMove}>
                {tr("移动到此处")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LessonFileManager;

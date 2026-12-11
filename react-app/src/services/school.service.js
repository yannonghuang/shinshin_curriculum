import http from "../http-common";
import authHeader from "./auth-header";

// The school directory -- see backend services/schools.js. Listing is
// public (the sign-up page needs it); adding/importing is super-only.
class SchoolDataService {
  // [{ code, name, address }] by code.
  getAll() {
    return http.get("/schools", { timeout: 20000 });
  }

  create({ code, name, address }) {
    return http.post("/schools", { code, name, address }, { headers: authHeader() });
  }

  // .xlsx/.csv with 学校编号/学校名称/地址 columns ->
  // { created, updated, unchanged, skipped: [{ row, code, reason }] }
  import(file) {
    const formData = new FormData();
    formData.append("file", file);
    return http.post("/schools/import", formData, {
      headers: { ...authHeader(), "content-type": "multipart/form-data" },
    });
  }
}

export default new SchoolDataService();

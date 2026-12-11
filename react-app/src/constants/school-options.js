// The school directory, loaded from the backend `schools` table (GET
// /api/schools) -- it used to be a static list here, but super-admins can now
// add and import schools (学校管理), so the table is the one source.
//
// Schools are *shown by address* everywhere (schoolLabel): the address is the
// school's registered name plus its location, which tells apart the many
// similarly-named schools. A school with no address falls back to its name,
// matching the backend's services/schools.js#schoolLabel.
import { useEffect, useState } from "react";
import SchoolDataService from "../services/school.service";

export const schoolLabel = (school) => (school ? school.address || school.name || "" : "");

// react-select option for a school: label is what's shown, name/address/code
// are kept for searching (schoolFilterOption).
export const schoolOption = (school) => ({
  value: school.code,
  label: schoolLabel(school),
  name: school.name,
  address: school.address,
});

let cache = null; // [{ code, name, address }] once loaded
let pending = null; // the in-flight load, shared by every caller
const listeners = new Set();

// Loads the directory once per page session; a failed load isn't cached, so
// the next caller retries (the request itself has a timeout, see
// school.service.js, so a hung request can't block this forever).
export const loadSchools = () => {
  if (cache) return Promise.resolve(cache);
  if (!pending) {
    pending = SchoolDataService.getAll()
      .then((res) => {
        cache = Array.isArray(res.data) ? res.data : [];
        listeners.forEach((fn) => fn(cache));
        return cache;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
};

// After 学校管理 adds/imports schools: reload, and update every mounted
// useSchools() user.
export const reloadSchools = () => {
  cache = null;
  return loadSchools();
};

// [{ code, name, address }] -- [] until loaded.
export const useSchools = () => {
  const [schools, setSchools] = useState(cache || []);
  useEffect(() => {
    listeners.add(setSchools);
    loadSchools().catch(() => {});
    return () => listeners.delete(setSchools);
  }, []);
  return schools;
};

export const findSchoolByCode = (schools, code) => (schools || []).find((s) => String(s.code) === String(code));

// react-select's default filterOption only matches an option's `label` --
// this matches partially (case-insensitively) against the code, the shown
// label, the name and the address, so a school can be found by any of them.
// `option.data` is react-select's own reference to the option object.
export const schoolFilterOption = (option, rawInput) => {
  const input = rawInput.trim().toLowerCase();
  if (!input) return true;
  const { value, label, name, address } = option.data;
  return [value, label, name, address].some((field) => field != null && String(field).toLowerCase().includes(input));
};

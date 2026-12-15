// Past paper finder (ported from the PastPaper Pro bot).
// Loads the paper list from the PastPaper Pro website API / Firestore, matches the user's choice
// (exam / stream / medium / subject / year, or a free-text search) and opens the PDF as a live stream.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { ALL_SUBJECTS } from './paper-data.js';

const SITE_URL = process.env.PAPER_SITE_URL || 'https://pastpaper-pro.vercel.app/';
const MAX_PDF_MB = Number(process.env.MAX_PDF_MB || 50);                       // streamed straight to WhatsApp, never held in RAM
const REQUEST_TIMEOUT_MS = 10000;
const CACHE_TTL_MS = Number(process.env.PAPERS_CACHE_MIN || 360) * 60 * 1000;   // the whole list is cached in RAM
const STREAM_TIMEOUT_MS = Number(process.env.STREAM_TIMEOUT_MS || 120 * 1000);  // max time for ONE paper (open + upload)

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "past-paper-pro-4c0cb";
const DATABASE = "(default)";
const COLLECTION = process.env.FIRESTORE_COLLECTION || "papers";
const FIRESTORE_BASE =
  process.env.FIRESTORE_BASE || "https://firestore.googleapis.com/v1";

const MAX_BYTES = MAX_PDF_MB * 1024 * 1024;

// Google / Catbox sometimes refuse unknown bot user-agents.
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// ================================
// ERRORS
// ================================

class PaperError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ================================
// TEXT HELPERS
// ================================

function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[–—]/g, "-")
    // keep \p{M}: Sinhala/Tamil vowel signs are combining marks
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// normalize + drop the word "and" so "A & B" == "A and B"
function norm2(value) {
  return normalize(value)
    .replace(/(^| )and( |$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasWord(text, word) {
  const t = normalize(text);
  const w = normalize(word);
  if (!t || !w) return false;
  return (` ${t} `).includes(` ${w} `);
}

// ================================
// FIRESTORE
// ================================

function getFirestoreValue(value) {
  if (!value) return null;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.integerValue !== undefined) return Number(value.integerValue);
  if (value.doubleValue !== undefined) return Number(value.doubleValue);
  if (value.booleanValue !== undefined) return value.booleanValue;
  if (value.timestampValue !== undefined) return value.timestampValue;
  if (value.referenceValue !== undefined) return value.referenceValue;
  if (value.nullValue !== undefined) return null;

  if (value.arrayValue) {
    return (value.arrayValue.values || []).map(getFirestoreValue);
  }

  if (value.mapValue) {
    const out = {};
    for (const [k, v] of Object.entries(value.mapValue.fields || {})) {
      out[k] = getFirestoreValue(v);
    }
    return out;
  }

  return null;
}

function firstString(...values) {
  for (const v of values) {
    if (v === undefined || v === null) continue;
    if (typeof v === "number") return String(v);
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

const URL_FIELD_NAMES = [
  "file", "fileUrl", "fileURL", "file_url", "url", "link", "pdf", "pdfUrl",
  "pdfURL", "pdf_url", "pdf_link", "paperUrl", "paperURL", "paper_url",
  "file_link", "driveLink", "driveUrl", "googleDriveLink", "googleDriveUrl",
  "driveFileUrl", "gdrive", "drive", "downloadUrl", "downloadURL",
  "download_link", "directLink", "download", "catbox", "catboxUrl",
  "path", "src", "href"
];

function looksLikeUrl(s) {
  return (
    typeof s === "string" &&
    (/^https?:\/\//i.test(s.trim()) ||
      /^\/\//.test(s.trim()) ||
      /(drive\.google\.com|docs\.google\.com|catbox\.moe|dropbox\.com)/i.test(s))
  );
}

function collectUrls(value, out) {
  if (value === null || value === undefined) return;

  if (typeof value === "string") {
    if (looksLikeUrl(value)) out.push(value.trim());
    return;
  }

  if (Array.isArray(value)) {
    value.forEach(v => collectUrls(v, out));
    return;
  }

  if (typeof value === "object") {
    // common shapes: { url: "..." }, { link: "..." }
    for (const v of Object.values(value)) collectUrls(v, out);
  }
}

// Every possible download link for a paper, best first.
function getFileUrls(raw) {
  const urls = [];

  for (const name of URL_FIELD_NAMES) {
    if (raw[name] !== undefined) collectUrls(raw[name], urls);
  }

  // Any other field that holds a link
  for (const [key, value] of Object.entries(raw)) {
    if (URL_FIELD_NAMES.includes(key)) continue;
    collectUrls(value, urls);
  }

  return Array.from(new Set(urls));
}

const PROVINCES = [
  "Western", "Central", "Southern", "Northern", "Eastern",
  "North Western", "North Central", "Uva", "Sabaragamuwa"
];
const PROV_RE = new RegExp(
  "\\b(" + PROVINCES.map(x => x.replace(" ", "[\\s-]?")).join("|") + ")\\b", "i"
);

// Same rules as the website (index.html detectType).
function detectPaperType(paper) {
  const t = normalize(paper.paperTypeRaw).replace(/\\s+/g, "");
  if (["model", "modelpaper", "modelpapers", "ආදර්ශ"].includes(t)) return "model";
  if (["provincial", "province", "provincialpaper", "provincialpapers", "පළාත්"].includes(t)) return "provincial";
  if (["past", "pastpaper", "pastpapers"].includes(t)) return "past";
  const title = String(paper.title || "");
  if (/provinc|පළාත/i.test(title) ||
      (PROV_RE.test(title) && /\bterm\b|ටර්ම්|වාර/i.test(title))) return "provincial";
  if (/\bmodel\b|ආදර්ශ|මාදිලි/i.test(title)) return "model";
  return "past";
}

function detectProvince(paper) {
  if (paper.provinceRaw) return paper.provinceRaw;
  const m = PROV_RE.exec(String(paper.title || ""));
  if (!m) return "";
  const k = m[1].toLowerCase().replace(/[\s-]+/g, " ");
  return PROVINCES.find(x => x.toLowerCase() === k) || "";
}

function firestoreDocumentToPaper(document) {
  const fields = document.fields || {};
  const raw = {};

  for (const [k, v] of Object.entries(fields)) {
    raw[k] = getFirestoreValue(v);
  }

  return rawToPaper(raw, document.name?.split("/").pop() || "");
}

// Builds a paper from a plain object (Firestore REST document OR the website /api/papers item).
function rawToPaper(raw, docId) {
  // Student NOTES must never be served as papers (notes live in the "notes"
  // collection, but guard anyway in case one is ever copied into "papers").
  const isNote = Boolean(raw.lesson || raw.studentEmail || raw.studentName) ||
    /raw\.githubusercontent\.com\/[^"\s]*\/notes\//i.test(JSON.stringify(raw.fileUrl || raw.file || ""));

  const paper = {
    isNote,
    id: docId || raw.id || "",
    exam: firstString(raw.exam, raw.level, raw.examType, raw.type),
    stream: firstString(raw.stream, raw.streamName),
    subject: firstString(raw.subject, raw.subjectName),
    year: firstString(raw.year, raw.examYear),
    medium: firstString(
      raw.medium, raw.language, raw.mediumName, raw.lang
    ),
    title: firstString(raw.title, raw.name, raw.paperName),
    paperTypeRaw: firstString(raw.paperType),
    provinceRaw: firstString(raw.province),
    term: firstString(raw.term),
    urls: getFileUrls(raw)
  };
  paper.paperType = detectPaperType(paper);
  paper.province = detectProvince(paper);

  paper.file = paper.urls[0] || "";

  if (!paper.title) {
    paper.title = [paper.year, paper.exam, paper.stream, paper.subject]
      .filter(Boolean)
      .join(" ");
  }

  return paper;
}

async function httpJson(url, timeoutMs = LIST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": BROWSER_UA, Accept: "application/json" }
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `Firestore request failed: ${response.status} ${text.slice(0, 300)}`
      );
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// The whole list is downloaded in pages of 300 documents; 10 s was too short on slow / free hosts.
const LIST_TIMEOUT_MS = Math.max(REQUEST_TIMEOUT_MS, Number(process.env.LIST_TIMEOUT_MS || 30000));
const SNAPSHOT_FILE =
  process.env.PAPERS_SNAPSHOT || path.join(os.tmpdir(), "pastpaper-papers-snapshot.json");

let cache = { time: 0, papers: null };

async function loadPapersFromFirestore() {
  const papers = [];
  let pageToken = "";
  let loggedShape = false;

  while (true) {
    const params = new URLSearchParams();
    params.set("pageSize", "300");
    if (pageToken) params.set("pageToken", pageToken);

    const url =
      `${FIRESTORE_BASE}/projects/${PROJECT_ID}/databases/${DATABASE}` +
      `/documents/${COLLECTION}?${params.toString()}`;

    const data = await httpJson(url);

    for (const document of data.documents || []) {
      const paper = firestoreDocumentToPaper(document);

      if (!loggedShape) {
        loggedShape = true;
        console.log(
          "Firestore sample fields:",
          Object.keys(document.fields || {}).join(", ")
        );
      }

      // Only need a subject/year and at least one link.
      if (!paper.isNote && paper.urls.length && (paper.subject || paper.title)) {
        papers.push(paper);
      }
    }

    pageToken = data.nextPageToken || "";
    if (!pageToken) break;
  }

  return papers;
}

// ---- Source 2: the website's public JSON list (https://<site>/api/papers) ----
// The website serves it from the Vercel CDN, so it does not use the Firestore quota and still
// works when the bot host cannot reach firestore.googleapis.com.
const WEBSITE_API =
  process.env.WEBSITE_API_URL ||
  `${String(SITE_URL).replace(/\/+$/, "")}/api/papers`;

async function loadPapersFromWebsite() {
  const data = await httpJson(WEBSITE_API);
  const list = Array.isArray(data) ? data :
    (data.papers || data.data || data.result?.papers || data.result?.data);
  if (!Array.isArray(list)) throw new Error("Website /api/papers returned an unexpected format");

  const papers = [];
  for (const item of list) {
    const paper = rawToPaper(item, item.id);
    if (!paper.isNote && paper.urls.length && (paper.subject || paper.title)) papers.push(paper);
  }
  if (!papers.length) throw new Error("Website /api/papers returned 0 papers");
  return papers;
}

// ---- Source 3: last good list saved on disk ----
function saveSnapshot(papers) {
  try { fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(papers)); } catch {}
}
function loadSnapshot() {
  try {
    const papers = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, "utf8"));
    return Array.isArray(papers) && papers.length ? papers : null;
  } catch { return null; }
}

async function loadPapersAnySource() {
  // PAPER_SOURCE=firestore -> Firestore first. Default: website first (no Firestore quota), then Firestore.
  const order = (process.env.PAPER_SOURCE || "").toLowerCase() === "firestore"
    ? [["Firestore", loadPapersFromFirestore], ["Website API", loadPapersFromWebsite]]
    : [["Website API", loadPapersFromWebsite], ["Firestore", loadPapersFromFirestore]];

  const errors = [];
  for (const [name, loader] of order) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const papers = await loader();
        console.log(`Papers loaded from ${name}: ${papers.length}`);
        saveSnapshot(papers);
        return papers;
      } catch (err) {
        const msg = `${name}: ${err.name === "AbortError" ? "timed out" : err.message}`;
        console.error("Paper source failed -", msg);
        if (attempt) errors.push(msg);
        else await new Promise(r => setTimeout(r, 800));
      }
    }
  }

  const snap = loadSnapshot();
  if (snap) {
    console.error("All paper sources failed, using the saved snapshot:", errors.join(" | "));
    return snap;
  }
  throw new Error(errors.join(" | "));
}

async function getAllPapers(force = false) {
  const now = Date.now();

  if (!force && cache.papers && now - cache.time < CACHE_TTL_MS) {
    return cache.papers;
  }

  try {
    const papers = await loadPapersAnySource();
    cache = { time: now, papers };
    return papers;
  } catch (err) {
    // Serve stale data rather than failing if every source hiccups.
    if (cache.papers) {
      console.error("Paper refresh failed, using cached list:", err.message);
      return cache.papers;
    }
    throw new PaperError("FIRESTORE", err.message);
  }
}

// ================================
// MATCHING
// ================================

const MEDIUMS = {
  sinhala: ["sinhala", "sinhalese", "සිංහල"],
  english: ["english", "ඉංග්රීසි", "ඉංග්‍රීසි"],
  tamil: ["tamil", "දෙමළ", "தமிழ்"]
};

function mediumKeyOf(text) {
  const t = normalize(text);
  const found = [];
  for (const [key, aliases] of Object.entries(MEDIUMS)) {
    if (aliases.some(a => t.includes(normalize(a)))) found.push(key);
  }
  return found;
}

function wantedMediumKey(medium) {
  const found = mediumKeyOf(medium);
  return found[0] || "";
}

// Mediums a paper EXPLICITLY declares (empty = unknown)
function paperMediums(paper) {
  const explicit = mediumKeyOf(paper.medium);
  if (explicit.length) return explicit;

  // Look in title/file name, but ignore the subject name itself
  // (subject "Sinhala" is not the same thing as Sinhala medium).
  let title = normalize(paper.title);
  const subj = normalize(paper.subject);
  if (subj) title = title.replace(subj, " ");

  const fromTitle = mediumKeyOf(title);
  if (fromTitle.length) return fromTitle;

  let fileName = "";
  try {
    fileName = decodeURIComponent(
      new URL(paper.file).pathname.split("/").pop() || ""
    );
  } catch {}

  let fileText = normalize(fileName.replace(/\.pdf$/i, ""));
  if (subj) fileText = fileText.replace(subj, " ");

  return mediumKeyOf(fileText);
}

function examKey(text) {
  const t = normalize(text);
  if (!t) return "";
  if (/(^| )(o l|ol|ordinary level)( |$)/.test(t)) return "O/L";
  if (/(^| )(a l|al|advanced level)( |$)/.test(t)) return "A/L";
  return "";
}

const STREAMS = [
  ["Technology", ["technology", "technological", "තාක්ෂණවේදය", "තාක්ෂණ"]],
  ["Commerce", ["commerce"]],
  ["Arts", ["arts", "art"]],
  ["Maths", ["maths", "mathematics", "math", "combined mathematics"]],
  ["Science", ["science", "bio", "biology", "biological science"]]
];

function streamKey(text) {
  for (const [key, aliases] of STREAMS) {
    if (aliases.some(a => hasWord(text, a) || normalize(text).includes(normalize(a)) && !/^[a-z ]+$/.test(normalize(a)))) {
      return key;
    }
  }
  return "";
}

// ---- subject aliases ----

const SUBJECT_ALIASES = [
  ["mathematics", "maths", "math"],
  ["combined mathematics", "combined maths", "combined math"],
  ["ict", "information communication technology"],
  ["sinhala", "sinhala language", "sinhala language literature"],
  ["english", "english language"],
  ["tamil", "tamil language"],
  ["buddhism", "buddhist religion"],
  ["civic education", "civics", "civic studies"],
  ["health", "health physical education"],
  ["drama theatre", "drama"],
  ["dancing", "dance"],
  ["accounting", "accountancy"],
  ["business accounting studies", "business accounting"],
  ["political science", "politics"],
  ["logic scientific method", "logic"],
  ["buddhist civilization", "buddhist civilisation"],
  ["greek roman civilization", "greek roman civilisation"],
  ["bio systems technology", "biosystems technology", "bio system technology"],
  ["science for technology", "sft"],
  ["engineering technology", "et"]
];

function subjectAliases(subject) {
  const key = norm2(subject);
  if (!key) return [];
  const group = SUBJECT_ALIASES.find(g => g.map(norm2).includes(key));
  return Array.from(new Set((group || [key]).map(norm2)));
}

// Words that may appear next to a subject name without changing the subject
const NOISE = new Set([
  "sinhala", "english", "tamil", "medium", "paper", "papers", "part", "i", "ii",
  "iii", "1", "2", "3", "new", "old", "syllabus", "term", "test", "model",
  "past", "exam", "gce", "o", "l", "a", "pdf", "marking", "scheme", "answers",
  "language", "literature"
]);

function subjectScore(paper, wanted) {
  const wantedAliases = subjectAliases(wanted);
  if (!wantedAliases.length) return 1; // no subject wanted

  const subj = norm2(paper.subject);

  if (subj) {
    if (wantedAliases.includes(subj)) return 100;

    // "ICT Sinhala Medium" style subjects: allow only harmless extra words
    for (const alias of wantedAliases) {
      if ((` ${subj} `).includes(` ${alias} `)) {
        const rest = (` ${subj} `)
          .replace(` ${alias} `, " ")
          .split(" ")
          .filter(Boolean);
        if (rest.every(w => NOISE.has(w))) return 70;
      }
    }

    return 0;
  }

  // Paper has no subject field: fall back to title
  const title = norm2(paper.title);
  if (wantedAliases.some(a => (` ${title} `).includes(` ${a} `))) return 40;

  return 0;
}

function yearMatches(paper, year) {
  if (!year) return true;
  const y = normalize(paper.year);
  if (y) return hasWord(y, year);
  return hasWord(paper.title, year);
}

function examMatches(paper, exam) {
  if (!exam) return true;
  const key = examKey(paper.exam);
  if (key) return key === exam;

  // no exam field – try title, otherwise don't exclude
  const fromTitle = examKey(paper.title);
  return fromTitle ? fromTitle === exam : true;
}

function streamMatches(paper, exam, stream) {
  if (!stream || exam === "O/L") return true;
  if (!paper.stream) return true;

  const key = streamKey(paper.stream);
  if (!key) return true; // unknown stream naming: don't exclude

  return key === stream;
}

function mediumMatches(paper, medium) {
  const wanted = wantedMediumKey(medium);
  if (!wanted) return { ok: true, explicit: false };

  const have = paperMediums(paper);
  if (!have.length) return { ok: true, explicit: false }; // unknown medium

  return { ok: have.includes(wanted), explicit: true };
}

// criteria: { exam, stream, medium, subject, year }
function rankPapers(papers, criteria) {
  const exam = examKey(criteria.exam) || "";
  const stream = criteria.stream ? streamKey(criteria.stream) : "";
  const year = String(criteria.year || "").trim();
  // Default = normal past papers (model / provincial papers only when asked).
  const wantType = criteria.paperType || "past";
  const wantProvince = String(criteria.province || "").toLowerCase();

  const ranked = [];

  for (const paper of papers) {
    if (paper.paperType !== wantType) continue;
    if (wantProvince && String(paper.province || "").toLowerCase() !== wantProvince) continue;
    if (!yearMatches(paper, year)) continue;
    if (!examMatches(paper, exam)) continue;
    if (!streamMatches(paper, exam, stream)) continue;

    const med = mediumMatches(paper, criteria.medium);
    if (!med.ok) continue;

    const sScore = subjectScore(paper, criteria.subject);
    if (criteria.subject && sScore === 0) continue;

    let score = sScore;
    if (med.explicit) score += 30;
    if (exam && examKey(paper.exam) === exam) score += 20;
    if (stream && paper.stream && streamKey(paper.stream) === stream) score += 20;

    // Prefer question papers over marking schemes when both exist
    if (/marking|scheme|answer/i.test(paper.title)) score -= 15;

    ranked.push({ paper, score });
  }

  ranked.sort((a, b) => b.score - a.score);
  return ranked.map(r => r.paper);
}

// ---- free-text search ("2025 O/L ICT Sinhala") ----

const LANGUAGE_SUBJECTS = ["sinhala", "english", "tamil"];

function parseQuery(query) {
  const text = normalize(query);

  const yearMatch = text.match(/(^| )(20\d{2}|19\d{2})( |$)/);
  const year = yearMatch ? yearMatch[2] : "";

  const exam = examKey(text);

  let stream = "";
  if (exam !== "O/L") {
    for (const [key, aliases] of STREAMS) {
      if (key === "Maths" || key === "Science") continue; // ambiguous words
      if (aliases.some(a => hasWord(text, a))) {
        stream = key;
        break;
      }
    }
    if (!stream && hasWord(text, "science")) stream = "Science";
  }

  // Find subjects mentioned, longest alias first
  const found = [];
  const haystack = ` ${norm2(text)} `;

  for (const subject of ALL_SUBJECTS) {
    for (const alias of subjectAliases(subject)) {
      const idx = haystack.indexOf(` ${alias} `);
      if (idx !== -1) found.push({ subject, alias, idx });
    }
  }

  found.sort((a, b) => b.alias.length - a.alias.length || a.idx - b.idx);

  const nonLanguage = found.filter(f => !LANGUAGE_SUBJECTS.includes(f.alias));
  const languages = found
    .filter(f => LANGUAGE_SUBJECTS.includes(f.alias))
    .sort((a, b) => a.idx - b.idx);

  let subject = "";
  let medium = "";

  if (nonLanguage.length) {
    subject = nonLanguage[0].subject;
    medium = wantedMediumKey(text);
  } else if (languages.length) {
    subject = languages[0].subject;
    medium = languages[1] ? languages[1].alias : "";
  }

  let paperType = "past";
  let province = "";
  if (/(^| )(provincial|province|පළාත්)( |$)/.test(text)) paperType = "provincial";
  else if (/(^| )(model|ආදර්ශ)( |$)/.test(text)) paperType = "model";
  for (const p of PROVINCES) {
    if (hasWord(text, p)) { province = p; paperType = "provincial"; break; }
  }

  return { year, exam, stream, subject, medium, paperType, province };
}

// ================================
// DOWNLOAD
// ================================

function resolveUrl(url) {
  let u = String(url || "").trim();
  if (!u) return "";
  if (u.startsWith("//")) u = "https:" + u;
  if (/^(files\.|litter\.)?catbox\.moe/i.test(u)) {
    u = "https://" + u;
  }
  try {
    return new URL(u, SITE_URL).href;
  } catch {
    return "";
  }
}

function getGoogleDriveId(url) {
  try {
    const u = new URL(url);
    const isGoogle =
      /(^|\.)(drive|docs)\.google\.com$/i.test(u.hostname) ||
      /drive\.usercontent\.google\.com$/i.test(u.hostname);

    if (!isGoogle) return null;

    const m =
      u.pathname.match(/\/file\/d\/([^/]+)/i) ||
      u.pathname.match(/\/d\/([^/]+)/i);
    if (m) return m[1];

    return u.searchParams.get("id") || null;
  } catch {
    return null;
  }
}

function fixHostedLink(url) {
  try {
    const u = new URL(url);
    if (/(^|\.)dropbox\.com$/i.test(u.hostname)) {
      u.searchParams.set("dl", "1");
      return u.href;
    }
    return url;
  } catch {
    return url;
  }
}

function pdfLike(buffer, contentType) {
  const head = buffer.subarray(0, 1024).toString("latin1");
  return head.includes("%PDF-") || /application\/pdf/i.test(contentType || "");
}

function cookieHeader(response) {
  const list = response.headers.getSetCookie
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")].filter(Boolean);

  return list.map(c => c.split(";")[0]).join("; ");
}

async function withRetry(fn, tries = 2) {
  let lastError;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      // Don't retry things that can't change
      if (err.code && err.code !== "NETWORK") throw err;
      await new Promise(r => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw lastError;
}

function decodeHtml(s) {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

// Google shows an HTML "can't scan for viruses" page for bigger files.
function parseDriveConfirm(html, baseUrl) {
  // New style: <form id="download-form" action="..."> + hidden inputs
  const form = html.match(/<form[^>]+action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/i);

  if (form) {
    try {
      const action = new URL(decodeHtml(form[1]), baseUrl);
      const inputs = form[2].match(/<input[^>]*>/gi) || [];

      for (const tag of inputs) {
        const name = tag.match(/name="([^"]*)"/i);
        const value = tag.match(/value="([^"]*)"/i);
        if (name) {
          action.searchParams.set(
            decodeHtml(name[1]),
            decodeHtml(value ? value[1] : "")
          );
        }
      }

      if (action.searchParams.get("id")) return action.href;
    } catch {}
  }

  // Old style: href="/uc?export=download&confirm=XXXX&id=..."
  const href = html.match(/href="(\/uc\?export=download[^"]+)"/i);
  if (href) {
    try {
      return new URL(decodeHtml(href[1]), "https://drive.google.com").href;
    } catch {}
  }

  const confirm = html.match(/confirm=([0-9A-Za-z_-]+)/);
  if (confirm) {
    const id = new URL(baseUrl).searchParams.get("id");
    if (id) {
      return (
        `https://drive.usercontent.google.com/download?id=${id}` +
        `&export=download&confirm=${confirm[1]}`
      );
    }
  }

  return null;
}


// ================================
// STREAM A PDF (no RAM copy, no cache)
// ================================
//
// The remote PDF is opened as a Node Readable and handed straight to Baileys,
// which encrypts + uploads it to WhatsApp chunk by chunk. Nothing is kept in
// RAM and nothing is cached by this bot. (WhatsApp media is end-to-end
// encrypted, so Baileys itself writes a short-lived encrypted temp file in the
// OS temp dir while uploading and deletes it right after - that part cannot be
// avoided.)

function bodyIsHtml(response) {
  return /html/i.test(response.headers.get("content-type") || "");
}

// Reads a small HTML page (Drive confirm page / landing page), bounded to 2 MB.
async function readSmallHtml(response) {
  const reader = response.body && response.body.getReader();
  if (!reader) throw new PaperError("NETWORK", "Download returned no body.");
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 2 * 1024 * 1024) {
      try { await reader.cancel(); } catch {}
      throw new PaperError("NOT_PDF", "Download page is unexpectedly large.");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Validates the first bytes, then returns a Readable that yields the whole file.
async function pdfStreamFromResponse(response, ctx) {
  if (!response.ok) {
    throw new PaperError("HTTP", `PDF download failed: ${response.status}`);
  }
  if (!response.body) {
    throw new PaperError("NETWORK", "Download returned no response body.");
  }

  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) {
    try { ctx.controller.abort(); } catch {}
    throw new PaperError("TOO_LARGE", "PDF is larger than the configured limit.");
  }

  const iter = response.body[Symbol.asyncIterator]();
  const first = await iter.next();
  if (first.done) throw new PaperError("NOT_PDF", "Empty download.");

  const firstBuf = Buffer.from(first.value);
  if (!pdfLike(firstBuf, response.headers.get("content-type"))) {
    try { ctx.controller.abort(); } catch {}
    throw new PaperError("NOT_PDF", "The selected URL did not return a PDF file.");
  }

  let total = 0;
  async function* body() {
    try {
      total += firstBuf.length;
      yield firstBuf;
      while (true) {
        const r = await iter.next();
        if (r.done) break;
        const buf = Buffer.from(r.value);
        total += buf.length;
        if (total > MAX_BYTES) {
          throw new PaperError("TOO_LARGE", "PDF is larger than the configured limit.");
        }
        yield buf;
      }
    } finally {
      clearTimeout(ctx.timer);
      try { ctx.controller.abort(); } catch {}
    }
  }

  return {
    stream: Readable.from(body(), { objectMode: false }),
    size: declared,
    url: response.url || ""
  };
}

function newCtx() {
  const controller = new AbortController();
  const ctx = { controller, timer: null };
  ctx.timer = setTimeout(() => controller.abort(), STREAM_TIMEOUT_MS);
  return ctx;
}

function fetchOpts(ctx, extraHeaders = {}) {
  return {
    redirect: "follow",
    signal: ctx.controller.signal,
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "application/pdf,*/*;q=0.8",
      ...extraHeaders
    }
  };
}

function wrapNetworkError(err) {
  if (err instanceof PaperError) return err;
  const cause = err.cause?.code || err.cause?.message || err.message;
  return new PaperError("NETWORK", `Download failed (${cause})`);
}

async function openFromDrive(id) {
  const starts = [
    `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${id}`
  ];

  let lastError = null;

  for (const start of starts) {
    const ctx = newCtx();
    try {
      const first = await fetch(start, fetchOpts(ctx));
      if (!first.ok) throw new PaperError("HTTP", `PDF download failed: ${first.status}`);

      if (!bodyIsHtml(first)) return await pdfStreamFromResponse(first, ctx);

      const html = await readSmallHtml(first);
      const next = parseDriveConfirm(html, first.url || start);

      if (next) {
        const cookies = cookieHeader(first);
        const second = await fetch(
          next, fetchOpts(ctx, cookies ? { Cookie: cookies } : {})
        );
        try {
          return await pdfStreamFromResponse(second, ctx);
        } catch (err) {
          if (err.code === "TOO_LARGE") throw err;
        }
      }

      if (/sign in|accounts\.google\.com|need access|request access/i.test(html)) {
        lastError = new PaperError("DRIVE_PRIVATE",
          "Google Drive file is not public (set sharing to 'Anyone with the link').");
      } else if (/quota|too many users|download quota/i.test(html)) {
        lastError = new PaperError("DRIVE_QUOTA",
          "Google Drive download quota exceeded for this file. Try again later.");
      } else {
        lastError = new PaperError("NOT_PDF", "Google Drive did not return a PDF file.");
      }
    } catch (err) {
      lastError = wrapNetworkError(err);
      if (lastError.code === "TOO_LARGE") { clearTimeout(ctx.timer); throw lastError; }
    }
    clearTimeout(ctx.timer);
    try { ctx.controller.abort(); } catch {}
  }

  throw lastError || new PaperError("NOT_PDF", "Google Drive download failed.");
}

async function openPdfStream(rawUrl, depth = 0) {
  const url = resolveUrl(rawUrl);
  if (!url) throw new PaperError("BAD_URL", `Invalid file URL: ${rawUrl}`);

  const driveId = getGoogleDriveId(url);
  if (driveId) return withRetry(() => openFromDrive(driveId));

  const target = fixHostedLink(url);
  const ctx = newCtx();

  try {
    const response = await fetch(target, fetchOpts(ctx));
    if (!response.ok) {
      throw new PaperError("HTTP", `PDF download failed: ${response.status}`);
    }

    if (!bodyIsHtml(response)) return await pdfStreamFromResponse(response, ctx);

    // HTML landing page that may contain the real PDF / Drive link.
    if (depth < 1) {
      const html = await readSmallHtml(response);
      const inner =
        html.match(/https?:\/\/[^\s"'<>]+\.pdf(\?[^\s"'<>]*)?/i) ||
        html.match(/https?:\/\/drive\.google\.com\/[^\s"'<>]+/i);

      if (inner && inner[0] !== target) {
        clearTimeout(ctx.timer);
        return await openPdfStream(decodeHtml(inner[0]), depth + 1);
      }
    }
    throw new PaperError("NOT_PDF", "The selected URL did not return a PDF file.");
  } catch (err) {
    clearTimeout(ctx.timer);
    try { ctx.controller.abort(); } catch {}
    throw wrapNetworkError(err);
  }
}

// ================================
// PUBLIC API
// ================================

function paperTitle(criteria) {
  return [criteria.year, criteria.exam, criteria.stream, criteria.subject, criteria.medium]
    .filter(Boolean).join(" ");
}

// Accepts either a criteria object { exam, stream, medium, subject, year, paperType, province }
// or a free-text query string. Returns the first working PDF as a live stream:
// { title, paper, link, stream, size }   |   { title, paper, link, tooLarge: true }
// | null when nothing matches.
async function openPaperStream(input) {
  const criteria = typeof input === "string" ? parseQuery(input) : input;
  console.log("Searching Firestore papers for:", JSON.stringify(criteria));

  let papers = await getAllPapers();
  console.log(`Firestore papers loaded: ${papers.length}`);

  let matches = rankPapers(papers, criteria);

  // Nothing found: a paper may have been added after the last refresh. Reload
  // the list at most once every 10 minutes (keeps Firestore reads low).
  if (!matches.length && Date.now() - cache.time > 10 * 60 * 1000) {
    papers = await getAllPapers(true);
    matches = rankPapers(papers, criteria);
  }

  if (!matches.length) {
    console.log("No matching paper found.");
    return null;
  }

  console.log(`Matches: ${matches.length} (trying best first)`);

  let lastError = null;
  let tried = 0;
  let tooLargeLink = null;

  for (const paper of matches.slice(0, 3)) {
    for (const link of paper.urls) {
      if (tried >= 6) break;
      tried++;
      console.log(`Trying: ${paper.title} -> ${link}`);

      try {
        const opened = await openPdfStream(link);
        return {
          title: paper.title || paperTitle(criteria),
          paper,
          link,
          stream: opened.stream,
          size: opened.size
        };
      } catch (err) {
        lastError = err;
        console.error(`Open failed [${err.code || "ERR"}]: ${err.message}`);
        if (err.code === "TOO_LARGE" && !tooLargeLink) {
          tooLargeLink = { title: paper.title || paperTitle(criteria), paper, link };
        }
      }
    }
  }

  // Too big to forward: let the caller send the link instead of failing.
  if (tooLargeLink) return { ...tooLargeLink, tooLarge: true };

  throw lastError || new PaperError("NOT_PDF", "No downloadable PDF.");
}

export {
  openPaperStream,
  PaperError,
  parseQuery,
  rankPapers,
  openPdfStream,
  parseDriveConfirm,
  getGoogleDriveId,
  firestoreDocumentToPaper,
  getAllPapers
};

// server.ts
import crypto6 from "crypto";
import express from "express";
import fs5 from "fs";
import path6 from "path";
import { fileURLToPath as fileURLToPath2 } from "url";
import dotenv from "dotenv";
import multer from "multer";
import { GoogleGenAI } from "@google/genai";

// server/appDb.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path2 from "node:path";
import mysql from "mysql2/promise";

// server/appRoot.ts
import path from "node:path";
import { fileURLToPath } from "node:url";
var moduleDir = path.dirname(fileURLToPath(import.meta.url));
var APP_ROOT = path.basename(moduleDir) === "server" ? path.resolve(moduleDir, "..") : moduleDir;

// server/appDb.ts
var INITIAL_ADMIN_EMAIL = "rynzulu@gmail.com";
var SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1e3;
var LOCAL_STORE_PATH = path2.resolve(APP_ROOT, "data", "app-store.json");
function emptyLocalStore() {
  return {
    version: 1,
    users: {},
    sessions: {},
    schools: {},
    schoolMembers: {},
    planningRecords: {},
    notifications: {},
    workLogs: {},
    curriculumMirror: {},
    packages: {},
    billingConfig: {},
    subscriptions: {},
    payments: {},
    usageLogs: {}
  };
}
function sanitizeId(input, fallbackPrefix = "id") {
  const cleaned = String(input || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 96);
  return cleaned || `${fallbackPrefix}-${Date.now()}`;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hexHash, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
function toIso(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value) return value;
  return (/* @__PURE__ */ new Date()).toISOString();
}
function parseJsonObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return {};
    }
  }
  return {};
}
function toSafeUser(row) {
  const p = row.profileJson || {};
  return {
    uid: row.uid,
    email: row.email,
    emailVerified: true,
    displayName: row.teacherName,
    teacherName: row.teacherName,
    role: row.role,
    schoolId: row.schoolId,
    schoolName: row.schoolName,
    tsNumber: String(p.tsNumber || ""),
    employeeNumber: String(p.employeeNumber || ""),
    jobTitle: String(p.jobTitle || "Class Teacher"),
    district: String(p.district || "Lusaka"),
    province: String(p.province || "Lusaka"),
    department: String(p.department || "Primary / Secondary"),
    defaultBoys: Math.max(0, Math.min(500, Math.round(Number(p.defaultBoys) || 24))),
    defaultGirls: Math.max(0, Math.min(500, Math.round(Number(p.defaultGirls) || 26))),
    academicYear: String(p.academicYear || (/* @__PURE__ */ new Date()).getUTCFullYear()),
    currentTerm: String(p.currentTerm || "Term 1"),
    ...typeof p.schoolLogoDataUrl === "string" ? { schoolLogoDataUrl: p.schoolLogoDataUrl } : {},
    showSchoolLogo: Boolean(p.showSchoolLogo),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}
var AppDatabase = class {
  constructor() {
    this.pool = null;
    this.mode = "local_json";
    this.ready = false;
    this.initError = null;
    this.localCache = null;
  }
  getMode() {
    return this.mode;
  }
  isReady() {
    return this.ready;
  }
  getInitError() {
    return this.initError;
  }
  isMysqlConfigured() {
    return Boolean(
      (process.env.DB_HOST || "").trim() && (process.env.DB_NAME || "").trim() && (process.env.DB_USER || "").trim()
    );
  }
  async init() {
    if (this.ready) return;
    if (this.isMysqlConfigured()) {
      try {
        const rawPort = (process.env.DB_PORT || "").trim();
        const parsedPort = rawPort ? Number(rawPort) : 3306;
        const safePort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 3306;
        if (rawPort && safePort !== parsedPort) {
          console.warn(
            `Invalid DB_PORT (${rawPort}); expected 1-65535. Using default MySQL port 3306.`
          );
        }
        const safeHost = (process.env.DB_HOST || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
        this.pool = mysql.createPool({
          host: safeHost,
          port: safePort,
          database: (process.env.DB_NAME || "").trim(),
          user: (process.env.DB_USER || "").trim(),
          password: process.env.DB_PASSWORD || "",
          waitForConnections: true,
          connectionLimit: 10,
          queueLimit: 0,
          charset: "utf8mb4"
        });
        await this.pool.query("SELECT 1");
        await this.ensureMysqlSchema();
        this.mode = "mysql";
        this.ready = true;
        this.initError = null;
        console.log("rYN Plan database connected: MySQL");
        return;
      } catch (err) {
        this.initError = err instanceof Error ? err.message : String(err);
        console.error("MySQL connection failed; falling back to local JSON store:", this.initError);
        this.pool = null;
      }
    }
    this.mode = "local_json";
    this.ensureLocalStore();
    this.ready = true;
    console.log("rYN Plan database mode: local JSON store (set DB_HOST, DB_NAME, DB_USER, DB_PASSWORD for MySQL)");
  }
  ensureLocalStore() {
    if (this.localCache) return this.localCache;
    fs.mkdirSync(path2.dirname(LOCAL_STORE_PATH), { recursive: true });
    if (fs.existsSync(LOCAL_STORE_PATH)) {
      try {
        const raw = JSON.parse(fs.readFileSync(LOCAL_STORE_PATH, "utf8"));
        this.localCache = { ...emptyLocalStore(), ...raw };
        return this.localCache;
      } catch {
      }
    }
    this.localCache = emptyLocalStore();
    this.persistLocalStore();
    return this.localCache;
  }
  persistLocalStore() {
    if (!this.localCache) return;
    fs.mkdirSync(path2.dirname(LOCAL_STORE_PATH), { recursive: true });
    const tmpPath = `${LOCAL_STORE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.localCache, null, 2), "utf8");
    fs.renameSync(tmpPath, LOCAL_STORE_PATH);
  }
  async ensureMysqlSchema() {
    if (!this.pool) return;
    const statements = [
      `CREATE TABLE IF NOT EXISTS users (
        uid VARCHAR(96) PRIMARY KEY,
        email VARCHAR(200) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        teacher_name VARCHAR(150) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'teacher',
        school_id VARCHAR(96) NOT NULL,
        school_name VARCHAR(200) NOT NULL,
        profile_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash CHAR(64) PRIMARY KEY,
        uid VARCHAR(96) NOT NULL,
        expires_at VARCHAR(40) NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        INDEX idx_sessions_uid (uid)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS schools (
        id VARCHAR(96) PRIMARY KEY,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS school_members (
        school_id VARCHAR(96) NOT NULL,
        uid VARCHAR(96) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        PRIMARY KEY (school_id, uid)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS planning_records (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(96) NOT NULL,
        school_id VARCHAR(96) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_planning_owner (owner_id),
        INDEX idx_planning_school (school_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS notifications (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(96) NOT NULL,
        school_id VARCHAR(96) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_notifications_owner (owner_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS work_logs (
        id VARCHAR(128) PRIMARY KEY,
        owner_id VARCHAR(96) NOT NULL,
        school_id VARCHAR(96) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_work_logs_owner (owner_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS curriculum_mirror (
        id VARCHAR(128) PRIMARY KEY,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS packages (
        id VARCHAR(128) PRIMARY KEY,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS billing_config (
        id VARCHAR(64) PRIMARY KEY,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS subscriptions (
        id VARCHAR(96) PRIMARY KEY,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS payments (
        id VARCHAR(128) PRIMARY KEY,
        user_id VARCHAR(96) NOT NULL,
        school_id VARCHAR(96) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_payments_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE IF NOT EXISTS usage_logs (
        id VARCHAR(128) PRIMARY KEY,
        user_id VARCHAR(96) NOT NULL,
        period_key VARCHAR(16) NOT NULL,
        data_json LONGTEXT NOT NULL,
        created_at VARCHAR(40) NOT NULL,
        updated_at VARCHAR(40) NOT NULL,
        INDEX idx_usage_user_period (user_id, period_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    ];
    for (const sql of statements) {
      await this.pool.query(sql);
    }
  }
  // ==================== USERS & AUTH ====================
  async countUsers() {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.query("SELECT COUNT(*) AS cnt FROM users");
      return Number(rows[0]?.cnt || 0);
    }
    return Object.keys(this.ensureLocalStore().users).length;
  }
  async findUserByEmail(email) {
    await this.init();
    const norm = String(email || "").trim().toLowerCase();
    if (!norm) return null;
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1",
        [norm]
      );
      if (!rows.length) return null;
      return this.mapMysqlUser(rows[0]);
    }
    const store = this.ensureLocalStore();
    return Object.values(store.users).find((u) => u.email.toLowerCase() === norm) || null;
  }
  async findUserByUid(uid) {
    await this.init();
    if (!uid) return null;
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM users WHERE uid = ? LIMIT 1",
        [uid]
      );
      if (!rows.length) return null;
      return this.mapMysqlUser(rows[0]);
    }
    return this.ensureLocalStore().users[uid] || null;
  }
  async listUsers() {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM users ORDER BY created_at DESC LIMIT 200"
      );
      return rows.map((r) => this.mapMysqlUser(r));
    }
    return Object.values(this.ensureLocalStore().users).sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt)
    );
  }
  mapMysqlUser(r) {
    return {
      uid: String(r.uid),
      email: String(r.email),
      passwordHash: String(r.password_hash),
      teacherName: String(r.teacher_name),
      role: r.role === "admin" ? "admin" : "teacher",
      schoolId: String(r.school_id),
      schoolName: String(r.school_name),
      profileJson: parseJsonObject(r.profile_json),
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at)
    };
  }
  async createUser(params) {
    await this.init();
    const normEmail = params.email.trim().toLowerCase().slice(0, 200);
    const existingCount = await this.countUsers();
    const role = params.forceRole ?? (existingCount === 0 || normEmail === INITIAL_ADMIN_EMAIL.toLowerCase() ? "admin" : "teacher");
    const uid = `usr-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const schoolName = (params.schoolName || "Zambia Basic School").trim().slice(0, 200);
    const schoolId = sanitizeId(schoolName, "school");
    const teacherName = (params.teacherName || "Educator").trim().slice(0, 150);
    const passwordHash = hashPassword(params.password);
    const profileJson = {
      tsNumber: "",
      employeeNumber: "",
      jobTitle: role === "admin" ? "School Administrator" : "Class Teacher",
      district: "Lusaka",
      province: "Lusaka",
      department: "General Education",
      defaultBoys: 24,
      defaultGirls: 26,
      academicYear: String((/* @__PURE__ */ new Date()).getUTCFullYear()),
      currentTerm: "Term 1",
      showSchoolLogo: false,
      ...params.profileJson || {}
    };
    const row = {
      uid,
      email: normEmail,
      passwordHash,
      teacherName,
      role,
      schoolId,
      schoolName,
      profileJson,
      createdAt: now,
      updatedAt: now
    };
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO users (uid, email, password_hash, teacher_name, role, school_id, school_name, profile_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.uid,
          row.email,
          row.passwordHash,
          row.teacherName,
          row.role,
          row.schoolId,
          row.schoolName,
          JSON.stringify(row.profileJson),
          row.createdAt,
          row.updatedAt
        ]
      );
    } else {
      const store = this.ensureLocalStore();
      store.users[row.uid] = row;
      this.persistLocalStore();
    }
    const existingSchool = await this.getSchool(schoolId);
    if (!existingSchool) {
      await this.upsertSchool(schoolId, {
        id: schoolId,
        name: schoolName,
        district: String(profileJson.district || "Lusaka"),
        province: String(profileJson.province || "Lusaka"),
        ownerId: uid
      });
    }
    await this.upsertSchoolMember(schoolId, uid, {
      uid,
      schoolId,
      displayName: teacherName,
      email: normEmail,
      role,
      status: "active"
    });
    return row;
  }
  async updateUserProfile(uid, patch) {
    await this.init();
    const existing = await this.findUserByUid(uid);
    if (!existing) return null;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const schoolName = (patch.schoolName ?? existing.schoolName).trim().slice(0, 200);
    const schoolId = sanitizeId(schoolName, "school");
    const teacherName = (patch.teacherName ?? existing.teacherName).trim().slice(0, 150);
    const role = patch.role ?? existing.role;
    const profileJson = { ...existing.profileJson, ...patch.profileJson || {} };
    const updated = {
      ...existing,
      teacherName,
      schoolId,
      schoolName,
      role,
      profileJson,
      updatedAt: now
    };
    if (this.pool) {
      await this.pool.execute(
        `UPDATE users
         SET teacher_name = ?, role = ?, school_id = ?, school_name = ?, profile_json = ?, updated_at = ?
         WHERE uid = ?`,
        [
          updated.teacherName,
          updated.role,
          updated.schoolId,
          updated.schoolName,
          JSON.stringify(updated.profileJson),
          updated.updatedAt,
          uid
        ]
      );
    } else {
      const store = this.ensureLocalStore();
      store.users[uid] = updated;
      this.persistLocalStore();
    }
    if (schoolId !== existing.schoolId) {
      const existingSchool = await this.getSchool(schoolId);
      if (!existingSchool) {
        await this.upsertSchool(schoolId, {
          id: schoolId,
          name: schoolName,
          district: String(profileJson.district || "Lusaka"),
          province: String(profileJson.province || "Lusaka"),
          ownerId: uid
        });
      }
    }
    await this.upsertSchoolMember(schoolId, uid, {
      uid,
      schoolId,
      displayName: teacherName,
      email: updated.email,
      role,
      status: "active"
    });
    return updated;
  }
  async createSession(uid) {
    await this.init();
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    const now = /* @__PURE__ */ new Date();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    const createdAt = now.toISOString();
    if (this.pool) {
      await this.pool.execute(
        "INSERT INTO sessions (token_hash, uid, expires_at, created_at) VALUES (?, ?, ?, ?)",
        [tokenHash, uid, expiresAt, createdAt]
      );
    } else {
      const store = this.ensureLocalStore();
      store.sessions[tokenHash] = { uid, expiresAt, createdAt };
      this.persistLocalStore();
    }
    return rawToken;
  }
  async validateSession(rawToken) {
    await this.init();
    if (!rawToken || rawToken.length < 16) return null;
    const tokenHash = hashToken(rawToken);
    const nowMs = Date.now();
    let session = null;
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT uid, expires_at FROM sessions WHERE token_hash = ? LIMIT 1",
        [tokenHash]
      );
      if (rows.length) {
        session = { uid: String(rows[0].uid), expiresAt: String(rows[0].expires_at) };
      }
    } else {
      const s = this.ensureLocalStore().sessions[tokenHash];
      if (s) session = { uid: s.uid, expiresAt: s.expiresAt };
    }
    if (!session) return null;
    const expMs = Date.parse(session.expiresAt);
    if (Number.isNaN(expMs) || expMs <= nowMs) {
      await this.revokeSession(rawToken);
      return null;
    }
    return this.findUserByUid(session.uid);
  }
  async revokeSession(rawToken) {
    await this.init();
    if (!rawToken) return;
    const tokenHash = hashToken(rawToken);
    if (this.pool) {
      await this.pool.execute("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
    } else {
      const store = this.ensureLocalStore();
      delete store.sessions[tokenHash];
      this.persistLocalStore();
    }
  }
  // ==================== SCHOOLS & MEMBERS ====================
  async getSchool(id) {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM schools WHERE id = ? LIMIT 1",
        [id]
      );
      if (!rows.length) return null;
      return {
        id: String(rows[0].id),
        data: parseJsonObject(rows[0].data_json),
        createdAt: String(rows[0].created_at),
        updatedAt: String(rows[0].updated_at)
      };
    }
    return this.ensureLocalStore().schools[id] || null;
  }
  async upsertSchool(id, data) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO schools (id, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), updated_at = VALUES(updated_at)`,
        [id, JSON.stringify(data), now, now]
      );
    } else {
      const store = this.ensureLocalStore();
      const prev = store.schools[id];
      store.schools[id] = { id, data, createdAt: prev?.createdAt || now, updatedAt: now };
      this.persistLocalStore();
    }
  }
  async listSchoolMembers(schoolId) {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM school_members WHERE school_id = ? LIMIT 100",
        [schoolId]
      );
      return rows.map((r) => ({
        id: String(r.uid),
        schoolId: String(r.school_id),
        data: parseJsonObject(r.data_json),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      }));
    }
    const store = this.ensureLocalStore();
    return Object.values(store.schoolMembers).filter((m) => m.schoolId === schoolId);
  }
  async upsertSchoolMember(schoolId, uid, data) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO school_members (school_id, uid, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), updated_at = VALUES(updated_at)`,
        [schoolId, uid, JSON.stringify(data), now, now]
      );
    } else {
      const store = this.ensureLocalStore();
      const key = `${schoolId}::${uid}`;
      const prev = store.schoolMembers[key];
      store.schoolMembers[key] = {
        id: uid,
        schoolId,
        data,
        createdAt: prev?.createdAt || now,
        updatedAt: now
      };
      this.persistLocalStore();
    }
  }
  // ==================== GENERIC OWNER-SCOPED COLLECTIONS ====================
  async listOwned(collection, ownerId, max = 200) {
    await this.init();
    const tableMap = {
      planningRecords: "planning_records",
      notifications: "notifications",
      workLogs: "work_logs"
    };
    const lim = Math.max(1, Math.min(500, Math.round(max)));
    if (this.pool) {
      const [rows] = await this.pool.execute(
        `SELECT * FROM ${tableMap[collection]} WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ${lim}`,
        [ownerId]
      );
      return rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        schoolId: String(r.school_id),
        data: parseJsonObject(r.data_json),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      }));
    }
    return Object.values(this.ensureLocalStore()[collection]).filter((d) => d.ownerId === ownerId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, lim);
  }
  async getOwned(collection, id) {
    await this.init();
    const tableMap = {
      planningRecords: "planning_records",
      notifications: "notifications",
      workLogs: "work_logs"
    };
    if (this.pool) {
      const [rows] = await this.pool.execute(
        `SELECT * FROM ${tableMap[collection]} WHERE id = ? LIMIT 1`,
        [id]
      );
      if (!rows.length) return null;
      const r = rows[0];
      return {
        id: String(r.id),
        ownerId: String(r.owner_id),
        schoolId: String(r.school_id),
        data: parseJsonObject(r.data_json),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      };
    }
    return this.ensureLocalStore()[collection][id] || null;
  }
  async upsertOwned(collection, doc) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const tableMap = {
      planningRecords: "planning_records",
      notifications: "notifications",
      workLogs: "work_logs"
    };
    const prev = await this.getOwned(collection, doc.id);
    const createdAt = prev?.createdAt || now;
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO ${tableMap[collection]} (id, owner_id, school_id, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), school_id = VALUES(school_id), updated_at = VALUES(updated_at)`,
        [doc.id, doc.ownerId, doc.schoolId, JSON.stringify(doc.data), createdAt, now]
      );
    } else {
      const store = this.ensureLocalStore();
      store[collection][doc.id] = {
        id: doc.id,
        ownerId: doc.ownerId,
        schoolId: doc.schoolId,
        data: doc.data,
        createdAt,
        updatedAt: now
      };
      this.persistLocalStore();
    }
    return { id: doc.id, ownerId: doc.ownerId, schoolId: doc.schoolId, data: doc.data, createdAt, updatedAt: now };
  }
  async deleteOwned(collection, id) {
    await this.init();
    const tableMap = {
      planningRecords: "planning_records",
      notifications: "notifications",
      workLogs: "work_logs"
    };
    if (this.pool) {
      await this.pool.execute(`DELETE FROM ${tableMap[collection]} WHERE id = ?`, [id]);
    } else {
      const store = this.ensureLocalStore();
      delete store[collection][id];
      this.persistLocalStore();
    }
  }
  // ==================== SIMPLE KEY/JSON COLLECTIONS ====================
  async listDocs(collection) {
    await this.init();
    const tableMap = {
      packages: "packages",
      billingConfig: "billing_config",
      subscriptions: "subscriptions",
      curriculumMirror: "curriculum_mirror"
    };
    if (this.pool) {
      const [rows] = await this.pool.execute(
        `SELECT * FROM ${tableMap[collection]} LIMIT 500`
      );
      return rows.map((r) => ({
        id: String(r.id),
        data: parseJsonObject(r.data_json),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      }));
    }
    return Object.values(this.ensureLocalStore()[collection]);
  }
  async getDoc(collection, id) {
    await this.init();
    const tableMap = {
      packages: "packages",
      billingConfig: "billing_config",
      subscriptions: "subscriptions",
      curriculumMirror: "curriculum_mirror"
    };
    if (this.pool) {
      const [rows] = await this.pool.execute(
        `SELECT * FROM ${tableMap[collection]} WHERE id = ? LIMIT 1`,
        [id]
      );
      if (!rows.length) return null;
      return {
        id: String(rows[0].id),
        data: parseJsonObject(rows[0].data_json),
        createdAt: String(rows[0].created_at),
        updatedAt: String(rows[0].updated_at)
      };
    }
    return this.ensureLocalStore()[collection][id] || null;
  }
  async upsertDoc(collection, id, data) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const tableMap = {
      packages: "packages",
      billingConfig: "billing_config",
      subscriptions: "subscriptions",
      curriculumMirror: "curriculum_mirror"
    };
    const prev = await this.getDoc(collection, id);
    const createdAt = prev?.createdAt || now;
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO ${tableMap[collection]} (id, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), updated_at = VALUES(updated_at)`,
        [id, JSON.stringify(data), createdAt, now]
      );
    } else {
      const store = this.ensureLocalStore();
      store[collection][id] = { id, data, createdAt, updatedAt: now };
      this.persistLocalStore();
    }
    return { id, data, createdAt, updatedAt: now };
  }
  async deleteDoc(collection, id) {
    await this.init();
    const tableMap = {
      packages: "packages",
      billingConfig: "billing_config",
      subscriptions: "subscriptions",
      curriculumMirror: "curriculum_mirror"
    };
    if (this.pool) {
      await this.pool.execute(`DELETE FROM ${tableMap[collection]} WHERE id = ?`, [id]);
    } else {
      const store = this.ensureLocalStore();
      delete store[collection][id];
      this.persistLocalStore();
    }
  }
  // ==================== PAYMENTS ====================
  async listPayments(filterUserId) {
    await this.init();
    if (this.pool) {
      const [rows] = filterUserId ? await this.pool.execute(
        "SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 200",
        [filterUserId]
      ) : await this.pool.execute(
        "SELECT * FROM payments ORDER BY created_at DESC LIMIT 300"
      );
      return rows.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        schoolId: String(r.school_id),
        data: parseJsonObject(r.data_json),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at)
      }));
    }
    const items = Object.values(this.ensureLocalStore().payments);
    return (filterUserId ? items.filter((p) => p.userId === filterUserId) : items).sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt)
    );
  }
  async getPayment(id) {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT * FROM payments WHERE id = ? LIMIT 1",
        [id]
      );
      if (!rows.length) return null;
      return {
        id: String(rows[0].id),
        userId: String(rows[0].user_id),
        schoolId: String(rows[0].school_id),
        data: parseJsonObject(rows[0].data_json),
        createdAt: String(rows[0].created_at),
        updatedAt: String(rows[0].updated_at)
      };
    }
    return this.ensureLocalStore().payments[id] || null;
  }
  async upsertPayment(doc) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const prev = await this.getPayment(doc.id);
    const createdAt = prev?.createdAt || now;
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO payments (id, user_id, school_id, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE data_json = VALUES(data_json), updated_at = VALUES(updated_at)`,
        [doc.id, doc.userId, doc.schoolId, JSON.stringify(doc.data), createdAt, now]
      );
    } else {
      const store = this.ensureLocalStore();
      store.payments[doc.id] = {
        id: doc.id,
        userId: doc.userId,
        schoolId: doc.schoolId,
        data: doc.data,
        createdAt,
        updatedAt: now
      };
      this.persistLocalStore();
    }
    return {
      id: doc.id,
      userId: doc.userId,
      schoolId: doc.schoolId,
      data: doc.data,
      createdAt,
      updatedAt: now
    };
  }
  // ==================== AI USAGE LOGS ====================
  async logUsage(params) {
    await this.init();
    const now = (/* @__PURE__ */ new Date()).toISOString();
    if (this.pool) {
      await this.pool.execute(
        `INSERT INTO usage_logs (id, user_id, period_key, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [params.id, params.userId, params.periodKey, JSON.stringify(params.data), now, now]
      );
    } else {
      const store = this.ensureLocalStore();
      store.usageLogs[params.id] = {
        id: params.id,
        userId: params.userId,
        periodKey: params.periodKey,
        data: params.data,
        createdAt: now,
        updatedAt: now
      };
      this.persistLocalStore();
    }
  }
  async countUsage(userId, periodKey) {
    await this.init();
    if (this.pool) {
      const [rows] = await this.pool.execute(
        "SELECT COUNT(*) AS cnt FROM usage_logs WHERE user_id = ? AND period_key = ?",
        [userId, periodKey]
      );
      return Number(rows[0]?.cnt || 0);
    }
    return Object.values(this.ensureLocalStore().usageLogs).filter(
      (l) => l.userId === userId && l.periodKey === periodKey
    ).length;
  }
};
var appDb = new AppDatabase();

// server/appRoutes.ts
import crypto3 from "node:crypto";

// server/billingGate.ts
import crypto2 from "node:crypto";
import fs2 from "node:fs";
import path3 from "node:path";
var DATA_DIR = path3.resolve(APP_ROOT, "data");
var STORE_PATH = path3.join(DATA_DIR, "billing-gate.json");
function getPeriodKey(date = /* @__PURE__ */ new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}
function defaultStore() {
  return {
    requirePaidAccess: false,
    subscriptions: {},
    usage: {},
    webhookReceipts: []
  };
}
var cachedStore = null;
function loadStore() {
  if (cachedStore) return cachedStore;
  try {
    if (fs2.existsSync(STORE_PATH)) {
      const raw = fs2.readFileSync(STORE_PATH, "utf8");
      const parsed = JSON.parse(raw);
      cachedStore = {
        requirePaidAccess: Boolean(parsed.requirePaidAccess),
        subscriptions: parsed.subscriptions && typeof parsed.subscriptions === "object" ? parsed.subscriptions : {},
        usage: parsed.usage && typeof parsed.usage === "object" ? parsed.usage : {},
        webhookReceipts: Array.isArray(parsed.webhookReceipts) ? parsed.webhookReceipts.slice(-200) : []
      };
      return cachedStore;
    }
  } catch (err) {
    console.warn("Warning: Could not read data/billing-gate.json, starting fresh:", err);
  }
  cachedStore = defaultStore();
  return cachedStore;
}
function saveStore(store) {
  try {
    if (!fs2.existsSync(DATA_DIR)) {
      fs2.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = `${STORE_PATH}.tmp`;
    fs2.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    fs2.renameSync(tmp, STORE_PATH);
  } catch (err) {
    console.warn("Warning: Could not persist data/billing-gate.json:", err);
  }
}
function getUserUsageCount(uid, periodKey = getPeriodKey()) {
  const store = loadStore();
  return Number(store.usage[`${uid}:${periodKey}`] || 0);
}
function recordUserUsage(uid) {
  const store = loadStore();
  const key = `${uid}:${getPeriodKey()}`;
  const next = Number(store.usage[key] || 0) + 1;
  store.usage[key] = next;
  saveStore(store);
  return next;
}
function setRequirePaidAccess(enabled) {
  const store = loadStore();
  store.requirePaidAccess = Boolean(enabled);
  saveStore(store);
  return store.requirePaidAccess;
}
function syncServerSubscription(snapshot) {
  const store = loadStore();
  store.subscriptions[snapshot.uid] = {
    uid: String(snapshot.uid).slice(0, 128),
    email: String(snapshot.email || "").slice(0, 200),
    packageId: String(snapshot.packageId).slice(0, 128),
    packageName: String(snapshot.packageName).slice(0, 100),
    status: snapshot.status,
    expiresAt: snapshot.expiresAt,
    monthlyAiQuota: Math.max(0, Math.min(1e5, Math.round(Number(snapshot.monthlyAiQuota) || 0))),
    unlimitedAi: Boolean(snapshot.unlimitedAi),
    allowedFrameworks: Array.isArray(snapshot.allowedFrameworks) ? snapshot.allowedFrameworks.filter((f) => f === "CBC" || f === "OBC") : ["CBC", "OBC"],
    allowedDocTypes: Array.isArray(snapshot.allowedDocTypes) ? snapshot.allowedDocTypes.slice(0, 12) : [],
    allowWordExport: Boolean(snapshot.allowWordExport),
    allowRecordsOfWork: Boolean(snapshot.allowRecordsOfWork),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  saveStore(store);
}
function removeServerSubscription(uid) {
  const store = loadStore();
  if (uid in store.subscriptions) {
    delete store.subscriptions[uid];
    saveStore(store);
  }
}
function checkUserEntitlement(params) {
  const store = loadStore();
  const usedThisMonth = getUserUsageCount(params.uid);
  const sub = store.subscriptions[params.uid] || null;
  if (params.isAdmin) {
    return {
      allowed: true,
      usedThisMonth,
      requirePaidAccess: store.requirePaidAccess,
      subscription: sub
    };
  }
  if (!store.requirePaidAccess) {
    return {
      allowed: true,
      usedThisMonth,
      requirePaidAccess: false,
      subscription: sub
    };
  }
  if (!sub) {
    return {
      allowed: false,
      statusCode: 402,
      code: "SUBSCRIPTION_REQUIRED",
      error: "An active subscription package is required to generate AI documents. Open Plans & Billing to pay via Mobile Money (MTN MoMo, Airtel Money, or Zamtel Kwacha) or contact your administrator.",
      usedThisMonth,
      requirePaidAccess: true,
      subscription: null
    };
  }
  if (sub.status === "suspended") {
    return {
      allowed: false,
      statusCode: 402,
      code: "SUBSCRIPTION_SUSPENDED",
      error: "Your subscription access is currently suspended. Please contact your administrator.",
      usedThisMonth,
      requirePaidAccess: true,
      subscription: sub
    };
  }
  const expiryMs = Date.parse(sub.expiresAt);
  if (sub.status === "expired" || Number.isNaN(expiryMs) || expiryMs <= Date.now()) {
    return {
      allowed: false,
      statusCode: 402,
      code: "SUBSCRIPTION_EXPIRED",
      error: `Your "${sub.packageName}" package has expired. Please renew via Mobile Money in Plans & Billing to restore AI document generation.`,
      usedThisMonth,
      requirePaidAccess: true,
      subscription: sub
    };
  }
  if (params.framework && sub.allowedFrameworks.length > 0 && !sub.allowedFrameworks.includes(params.framework)) {
    return {
      allowed: false,
      statusCode: 403,
      code: "FRAMEWORK_NOT_INCLUDED",
      error: `Your "${sub.packageName}" package does not include ${params.framework} planning. Please upgrade in Plans & Billing.`,
      usedThisMonth,
      requirePaidAccess: true,
      subscription: sub
    };
  }
  if (params.action === "generate" && params.docType && sub.allowedDocTypes.length > 0 && !sub.allowedDocTypes.includes(params.docType)) {
    return {
      allowed: false,
      statusCode: 403,
      code: "DOCTYPE_NOT_INCLUDED",
      error: `Your "${sub.packageName}" package does not include this document type. Please upgrade in Plans & Billing.`,
      usedThisMonth,
      requirePaidAccess: true,
      subscription: sub
    };
  }
  if (!sub.unlimitedAi && usedThisMonth >= sub.monthlyAiQuota) {
    return {
      allowed: false,
      statusCode: 429,
      code: "AI_QUOTA_EXCEEDED",
      error: `You have reached your monthly AI generation limit (${sub.monthlyAiQuota} documents) for "${sub.packageName}". Please upgrade in Plans & Billing or wait until next month.`,
      usedThisMonth,
      requirePaidAccess: true,
      subscription: sub
    };
  }
  return {
    allowed: true,
    usedThisMonth,
    requirePaidAccess: true,
    subscription: sub
  };
}
function getBillingGateSummary() {
  const store = loadStore();
  const periodKey = getPeriodKey();
  const totalAiThisMonth = Object.entries(store.usage).filter(([k]) => k.endsWith(`:${periodKey}`)).reduce((sum, [, count]) => sum + Number(count || 0), 0);
  const webhookSecret = (process.env.MOMO_WEBHOOK_SECRET || "").trim();
  return {
    requirePaidAccess: store.requirePaidAccess,
    syncedSubscriptions: Object.keys(store.subscriptions).length,
    totalAiThisMonth,
    periodKey,
    webhookConfigured: webhookSecret.length >= 16,
    gatewayProvider: (process.env.MOMO_PROVIDER || "").trim() || "manual_verification",
    recentWebhookReceipts: store.webhookReceipts.slice(-20).reverse()
  };
}
function verifyWebhookSignature(rawBody, signatureHeader) {
  const secret = (process.env.MOMO_WEBHOOK_SECRET || "").trim();
  if (secret.length < 16 || !signatureHeader) return false;
  const expected = crypto2.createHmac("sha256", secret).update(rawBody).digest("hex");
  const provided = signatureHeader.replace(/^sha256=/i, "").trim();
  const bufA = Buffer.from(expected, "utf8");
  const bufB = Buffer.from(provided, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto2.timingSafeEqual(bufA, bufB);
}
function recordWebhookReceipt(entry) {
  const store = loadStore();
  store.webhookReceipts.push({
    reference: String(entry.reference || "").slice(0, 80),
    provider: String(entry.provider || "").slice(0, 40),
    amountZmw: Math.max(0, Math.round(Number(entry.amountZmw) || 0)),
    status: String(entry.status || "received").slice(0, 40),
    receivedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  if (store.webhookReceipts.length > 200) {
    store.webhookReceipts = store.webhookReceipts.slice(-200);
  }
  saveStore(store);
}

// server/appRoutes.ts
var SESSION_COOKIE_NAME = "ryn_session";
var SESSION_MAX_AGE_SEC = 14 * 24 * 60 * 60;
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}
function extractSessionToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const t = authHeader.slice(7).trim();
    if (t) return { token: t, viaCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}
function verifyCsrfIfCookie(req, viaCookie) {
  if (!viaCookie) return true;
  if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return true;
  const customHeader = req.headers["x-requested-with"];
  if (customHeader === "rYN-Plan") return true;
  const origin = req.headers.origin;
  const host = (req.headers["x-forwarded-host"] || req.headers.host || "").toString().split(",")[0].trim();
  if (typeof origin === "string" && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}
function setSessionCookie(res, token) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${SESSION_MAX_AGE_SEC}`
  );
}
function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
  );
}
function makeId(prefix) {
  return sanitizeId(`${prefix}-${Date.now()}-${crypto3.randomBytes(4).toString("hex")}`, prefix);
}
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
function currentPeriodKey(date = /* @__PURE__ */ new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}
async function requireUser(req, res, next) {
  const { token, viaCookie } = extractSessionToken(req);
  if (!token) {
    res.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  if (!verifyCsrfIfCookie(req, viaCookie)) {
    res.status(403).json({ error: "Invalid request origin." });
    return;
  }
  const user = await appDb.validateSession(token);
  if (!user) {
    res.status(401).json({ error: "Session expired. Please sign in again." });
    return;
  }
  req.appUser = user;
  req.sessionToken = token;
  next();
}
async function requireAdmin(req, res, next) {
  await requireUser(req, res, () => {
    if (!req.appUser || req.appUser.role !== "admin") {
      res.status(403).json({ error: "Administrator access required." });
      return;
    }
    next();
  });
}
function toSubSnapshot(id, data) {
  return {
    uid: id,
    email: String(data.email || ""),
    packageId: String(data.packageId || ""),
    packageName: String(data.packageName || "Plan"),
    status: ["active", "trial", "expired", "suspended"].includes(String(data.status)) ? data.status : "expired",
    expiresAt: String(data.expiresAt || (/* @__PURE__ */ new Date()).toISOString()),
    monthlyAiQuota: Math.max(0, Math.round(Number(data.monthlyAiQuota) || 0)),
    unlimitedAi: Boolean(data.unlimitedAi),
    allowedFrameworks: Array.isArray(data.allowedFrameworks) ? data.allowedFrameworks : ["CBC", "OBC"],
    allowedDocTypes: Array.isArray(data.allowedDocTypes) ? data.allowedDocTypes : ["lesson_plan"],
    allowWordExport: Boolean(data.allowWordExport),
    allowRecordsOfWork: Boolean(data.allowRecordsOfWork),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function registerAppRoutes(app) {
  app.get("/api/auth/me", async (req, res) => {
    try {
      const userCount = await appDb.countUsers();
      const { token } = extractSessionToken(req);
      const user = token ? await appDb.validateSession(token) : null;
      res.json({
        user: user ? toSafeUser(user) : null,
        token: user ? token : null,
        needsAdminSetup: userCount === 0,
        initialAdminEmail: INITIAL_ADMIN_EMAIL,
        dbMode: appDb.getMode()
      });
    } catch {
      res.status(500).json({ error: "Unable to check session status." });
    }
  });
  app.post("/api/auth/register", async (req, res) => {
    try {
      const body = req.body ?? {};
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const teacherName = String(body.teacherName || body.name || "").trim();
      const schoolName = String(body.schoolName || "Zambia Basic School").trim();
      if (!isValidEmail(email)) {
        res.status(400).json({ error: "Enter a valid email address." });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: "Password must be at least 8 characters." });
        return;
      }
      if (teacherName.length < 2) {
        res.status(400).json({ error: "Enter your full name." });
        return;
      }
      const existing = await appDb.findUserByEmail(email);
      if (existing) {
        res.status(409).json({ error: "An account with this email already exists. Please sign in." });
        return;
      }
      const userCount = await appDb.countUsers();
      const role = userCount === 0 ? "admin" : "teacher";
      const user = await appDb.createUser({
        email,
        password,
        teacherName,
        schoolName,
        forceRole: role
      });
      const token = await appDb.createSession(user.uid);
      setSessionCookie(res, token);
      res.status(201).json({
        user: toSafeUser(user),
        token,
        dbMode: appDb.getMode()
      });
    } catch (err) {
      console.error("Register error:", err);
      res.status(500).json({ error: "Unable to create account right now." });
    }
  });
  app.post("/api/auth/login", async (req, res) => {
    try {
      const body = req.body ?? {};
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!email || !password) {
        res.status(400).json({ error: "Enter both your email and password." });
        return;
      }
      const user = await appDb.findUserByEmail(email);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        res.status(401).json({ error: "Incorrect email or password." });
        return;
      }
      const token = await appDb.createSession(user.uid);
      setSessionCookie(res, token);
      res.json({
        user: toSafeUser(user),
        token,
        dbMode: appDb.getMode()
      });
    } catch (err) {
      console.error("Login error:", err);
      res.status(500).json({ error: "Unable to sign in right now." });
    }
  });
  app.post("/api/auth/logout", async (req, res) => {
    try {
      const { token } = extractSessionToken(req);
      if (token) await appDb.revokeSession(token);
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch {
      clearSessionCookie(res);
      res.json({ ok: true });
    }
  });
  app.put("/api/auth/profile", requireUser, async (req, res) => {
    try {
      const user = req.appUser;
      const b = req.body ?? {};
      const updated = await appDb.updateUserProfile(user.uid, {
        teacherName: typeof b.teacherName === "string" ? b.teacherName.slice(0, 150) : user.teacherName,
        schoolName: typeof b.schoolName === "string" ? b.schoolName.slice(0, 200) : user.schoolName,
        profileJson: {
          tsNumber: String(b.tsNumber ?? user.profileJson.tsNumber ?? "").slice(0, 60),
          employeeNumber: String(b.employeeNumber ?? user.profileJson.employeeNumber ?? "").slice(0, 60),
          jobTitle: String(b.jobTitle ?? user.profileJson.jobTitle ?? "").slice(0, 120),
          district: String(b.district ?? user.profileJson.district ?? "").slice(0, 120),
          province: String(b.province ?? user.profileJson.province ?? "").slice(0, 120),
          department: String(b.department ?? user.profileJson.department ?? "").slice(0, 120),
          defaultBoys: Math.max(0, Math.min(500, Math.round(Number(b.defaultBoys ?? user.profileJson.defaultBoys ?? 0)))),
          defaultGirls: Math.max(0, Math.min(500, Math.round(Number(b.defaultGirls ?? user.profileJson.defaultGirls ?? 0)))),
          academicYear: String(b.academicYear ?? user.profileJson.academicYear ?? "2026").slice(0, 20),
          currentTerm: String(b.currentTerm ?? user.profileJson.currentTerm ?? "Term 1").slice(0, 20),
          ...typeof b.schoolLogoDataUrl === "string" ? { schoolLogoDataUrl: b.schoolLogoDataUrl.slice(0, 45e4) } : {},
          ...b.showSchoolLogo !== void 0 ? { showSchoolLogo: Boolean(b.showSchoolLogo) } : {}
        }
      });
      res.json({ user: updated ? toSafeUser(updated) : toSafeUser(user) });
    } catch {
      res.status(500).json({ error: "Unable to update profile." });
    }
  });
  app.get("/api/data/records", requireUser, async (req, res) => {
    const items = await appDb.listOwned("planningRecords", req.appUser.uid, 200);
    res.json({
      items: items.map((d) => ({
        ...d.data,
        id: d.id,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt
      }))
    });
  });
  app.post("/api/data/records", requireUser, async (req, res) => {
    const user = req.appUser;
    const b = req.body ?? {};
    const id = makeId("doc");
    const data = {
      id,
      ownerId: user.uid,
      schoolId: user.schoolId,
      type: String(b.type || "lesson_plan"),
      title: String(b.title || "Untitled Document").slice(0, 300),
      subject: String(b.subject || "").slice(0, 150),
      grade: String(b.grade || "").slice(0, 100),
      framework: b.framework === "OBC" ? "OBC" : "CBC",
      ...typeof b.schemeId === "string" && b.schemeId ? { schemeId: b.schemeId.slice(0, 128) } : {},
      ...typeof b.forecastId === "string" && b.forecastId ? { forecastId: b.forecastId.slice(0, 128) } : {},
      ...typeof b.lessonPlanId === "string" && b.lessonPlanId ? { lessonPlanId: b.lessonPlanId.slice(0, 128) } : {},
      ...typeof b.weekNumber === "number" ? { weekNumber: Math.max(1, Math.min(52, Math.round(b.weekNumber))) } : {},
      ...typeof b.dayOfWeek === "string" && b.dayOfWeek ? { dayOfWeek: b.dayOfWeek.slice(0, 20) } : {},
      needsSync: false,
      version: 1,
      content: b.content ?? {}
    };
    const saved = await appDb.upsertOwned("planningRecords", {
      id,
      ownerId: user.uid,
      schoolId: user.schoolId,
      data
    });
    res.status(201).json({
      item: { ...saved.data, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt }
    });
  });
  app.put("/api/data/records/:id", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("planningRecords", id);
    if (!existing) {
      res.status(404).json({ error: "Record not found." });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed to update this record." });
      return;
    }
    const b = req.body ?? {};
    const title = String(b.title ?? existing.data.title ?? "Untitled").slice(0, 300);
    const nextVersion = Math.max(1, Math.round(Number(existing.data.version) || 1) + 1);
    const updatedData = {
      ...existing.data,
      title,
      version: nextVersion,
      content: b.content ?? existing.data.content
    };
    await appDb.upsertOwned("planningRecords", {
      id,
      ownerId: existing.ownerId,
      schoolId: existing.schoolId || user.schoolId,
      data: updatedData
    });
    let affectedCount = 0;
    const recType = String(existing.data.type || "");
    if (recType === "scheme" || recType === "weekly_forecast") {
      const all = await appDb.listOwned("planningRecords", existing.ownerId, 200);
      const impacted = all.filter(
        (d) => d.id !== id && (recType === "scheme" && d.data.schemeId === id || recType === "weekly_forecast" && d.data.forecastId === id)
      );
      if (impacted.length > 0) {
        affectedCount = impacted.length;
        const noticeText = `Upstream ${recType === "scheme" ? "Scheme of Work" : "Weekly Forecast"} "${title}" was updated to v${nextVersion}. Review this linked document to stay aligned.`;
        for (const dep of impacted.slice(0, 40)) {
          await appDb.upsertOwned("planningRecords", {
            id: dep.id,
            ownerId: dep.ownerId,
            schoolId: dep.schoolId || user.schoolId,
            data: { ...dep.data, needsSync: true, syncNotice: noticeText.slice(0, 500) }
          });
        }
        const ntfId = makeId("ntf");
        await appDb.upsertOwned("notifications", {
          id: ntfId,
          ownerId: existing.ownerId,
          schoolId: existing.schoolId || user.schoolId,
          data: {
            id: ntfId,
            severity: "warning",
            sourceDocId: id,
            sourceDocType: recType,
            sourceTitle: title,
            affectedCount,
            message: `${title} updated to v${nextVersion} \u2014 ${affectedCount} linked document(s) flagged for review.`,
            dismissed: false
          }
        });
      }
    }
    res.json({ ok: true, affectedCount, version: nextVersion });
  });
  app.post("/api/data/records/:id/ack-sync", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("planningRecords", id);
    if (!existing) {
      res.status(404).json({ error: "Record not found." });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    await appDb.upsertOwned("planningRecords", {
      id,
      ownerId: existing.ownerId,
      schoolId: existing.schoolId || user.schoolId,
      data: { ...existing.data, needsSync: false, syncNotice: "" }
    });
    res.json({ ok: true });
  });
  app.delete("/api/data/records/:id", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("planningRecords", id);
    if (!existing) {
      res.json({ ok: true });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    await appDb.deleteOwned("planningRecords", id);
    res.json({ ok: true });
  });
  app.get("/api/data/notifications", requireUser, async (req, res) => {
    const items = await appDb.listOwned("notifications", req.appUser.uid, 50);
    res.json({
      items: items.map((d) => ({
        id: d.id,
        severity: "warning",
        title: String(d.data.sourceTitle || "Upstream Change Detected"),
        message: String(d.data.message || ""),
        sourceDocumentId: String(d.data.sourceDocId || ""),
        affectedDocumentIds: [],
        dismissed: Boolean(d.data.dismissed),
        createdAt: d.createdAt
      })).filter((n) => !n.dismissed)
    });
  });
  app.post("/api/data/notifications/:id/dismiss", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("notifications", id);
    if (!existing) {
      res.json({ ok: true });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    await appDb.upsertOwned("notifications", {
      id,
      ownerId: existing.ownerId,
      schoolId: existing.schoolId || user.schoolId,
      data: { ...existing.data, dismissed: true }
    });
    res.json({ ok: true });
  });
  app.get("/api/data/work-logs", requireUser, async (req, res) => {
    const items = await appDb.listOwned("workLogs", req.appUser.uid, 200);
    res.json({
      items: items.map((d) => {
        const wk = Number(d.data.weekNumber || 1);
        return {
          ...d.data,
          id: d.id,
          weekNumber: wk,
          plannedDate: `Week ${wk}`,
          createdAt: d.createdAt,
          updatedAt: d.updatedAt
        };
      }).sort((a, b) => a.weekNumber - b.weekNumber)
    });
  });
  app.post("/api/data/work-logs", requireUser, async (req, res) => {
    const user = req.appUser;
    const b = req.body ?? {};
    const id = makeId("wlog");
    const saved = await appDb.upsertOwned("workLogs", {
      id,
      ownerId: user.uid,
      schoolId: user.schoolId,
      data: {
        id,
        schemeId: typeof b.schemeId === "string" ? b.schemeId.slice(0, 128) : "manual-scheme",
        framework: b.framework === "OBC" ? "OBC" : "CBC",
        grade: String(b.grade || "").slice(0, 100),
        subject: String(b.subject || "").slice(0, 150),
        term: String(b.term || "Term 1").slice(0, 20),
        academicYear: String(b.academicYear || (/* @__PURE__ */ new Date()).getUTCFullYear()).slice(0, 20),
        weekNumber: Math.max(1, Math.min(52, Math.round(Number(b.weekNumber) || 1))),
        topic: String(b.topic || "Topic").slice(0, 300),
        subTopic: String(b.subTopic || "").slice(0, 300),
        specificOutcome: String(b.specificOutcome || "").slice(0, 1e3),
        status: String(b.status || "planned"),
        dateTaught: String(b.dateTaught || "").slice(0, 40),
        challengesEncountered: String(b.challengesEncountered || "").slice(0, 1500),
        remedialActivities: String(b.remedialActivities || "").slice(0, 1500),
        teacherRemarks: String(b.teacherRemarks || "").slice(0, 1500)
      }
    });
    res.status(201).json({
      item: { ...saved.data, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt }
    });
  });
  app.post("/api/data/work-logs/bulk", requireUser, async (req, res) => {
    const user = req.appUser;
    const entries = Array.isArray((req.body ?? {}).entries) ? req.body.entries : [];
    let count = 0;
    for (const b of entries.slice(0, 60)) {
      const id = makeId("wlog");
      await appDb.upsertOwned("workLogs", {
        id,
        ownerId: user.uid,
        schoolId: user.schoolId,
        data: {
          id,
          schemeId: typeof b.schemeId === "string" ? b.schemeId.slice(0, 128) : "manual-scheme",
          framework: b.framework === "OBC" ? "OBC" : "CBC",
          grade: String(b.grade || "").slice(0, 100),
          subject: String(b.subject || "").slice(0, 150),
          term: String(b.term || "Term 1").slice(0, 20),
          academicYear: String(b.academicYear || (/* @__PURE__ */ new Date()).getUTCFullYear()).slice(0, 20),
          weekNumber: Math.max(1, Math.min(52, Math.round(Number(b.weekNumber) || 1))),
          topic: String(b.topic || "Topic").slice(0, 300),
          subTopic: String(b.subTopic || "").slice(0, 300),
          specificOutcome: String(b.specificOutcome || "").slice(0, 1e3),
          status: "planned",
          dateTaught: "",
          challengesEncountered: "",
          remedialActivities: "",
          teacherRemarks: ""
        }
      });
      count++;
    }
    res.status(201).json({ count });
  });
  app.put("/api/data/work-logs/:id", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("workLogs", id);
    if (!existing) {
      res.status(404).json({ error: "Work log not found." });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    const b = req.body ?? {};
    await appDb.upsertOwned("workLogs", {
      id,
      ownerId: existing.ownerId,
      schoolId: existing.schoolId || user.schoolId,
      data: {
        ...existing.data,
        ...b.status !== void 0 ? { status: String(b.status) } : {},
        ...b.dateTaught !== void 0 ? { dateTaught: String(b.dateTaught).slice(0, 40) } : {},
        ...b.challengesEncountered !== void 0 ? { challengesEncountered: String(b.challengesEncountered).slice(0, 1500) } : {},
        ...b.remedialActivities !== void 0 ? { remedialActivities: String(b.remedialActivities).slice(0, 1500) } : {},
        ...b.teacherRemarks !== void 0 ? { teacherRemarks: String(b.teacherRemarks).slice(0, 1500) } : {},
        ...b.topic !== void 0 ? { topic: String(b.topic).slice(0, 300) } : {},
        ...b.subTopic !== void 0 ? { subTopic: String(b.subTopic).slice(0, 300) } : {},
        ...b.specificOutcome !== void 0 ? { specificOutcome: String(b.specificOutcome).slice(0, 1e3) } : {}
      }
    });
    res.json({ ok: true });
  });
  app.delete("/api/data/work-logs/:id", requireUser, async (req, res) => {
    const user = req.appUser;
    const id = String(req.params.id || "");
    const existing = await appDb.getOwned("workLogs", id);
    if (!existing) {
      res.json({ ok: true });
      return;
    }
    if (existing.ownerId !== user.uid && user.role !== "admin") {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    await appDb.deleteOwned("workLogs", id);
    res.json({ ok: true });
  });
  app.get("/api/schools/:schoolId/members", requireAdmin, async (req, res) => {
    const schoolId = sanitizeId(String(req.params.schoolId || req.appUser.schoolId), "school");
    const members = await appDb.listSchoolMembers(schoolId);
    res.json({
      items: members.map((m) => ({
        uid: String(m.data.uid || m.id),
        schoolId: String(m.data.schoolId || schoolId),
        displayName: String(m.data.displayName || "Educator"),
        email: String(m.data.email || ""),
        role: m.data.role === "admin" ? "admin" : "teacher",
        status: m.data.status === "inactive" ? "inactive" : "active",
        createdAt: m.createdAt,
        updatedAt: m.updatedAt
      }))
    });
  });
  app.put("/api/schools/:schoolId/members/:memberUid", requireAdmin, async (req, res) => {
    const schoolId = sanitizeId(String(req.params.schoolId || ""), "school");
    const memberUid = String(req.params.memberUid || "");
    const b = req.body ?? {};
    const role = b.role === "admin" ? "admin" : "teacher";
    const status = b.status === "inactive" ? "inactive" : "active";
    const existing = await appDb.findUserByUid(memberUid);
    if (existing) {
      await appDb.updateUserProfile(memberUid, { role });
    }
    await appDb.upsertSchoolMember(schoolId, memberUid, {
      uid: memberUid,
      schoolId,
      displayName: existing?.teacherName || "Educator",
      email: existing?.email || "",
      role,
      status
    });
    res.json({ ok: true });
  });
  app.post("/api/data/curriculum-mirror", requireAdmin, async (req, res) => {
    const b = req.body ?? {};
    const id = sanitizeId(String(b.id || ""), "cur");
    await appDb.upsertDoc("curriculumMirror", id, b);
    res.json({ ok: true });
  });
  app.get("/api/billing/packages", requireUser, async (_req, res) => {
    const items = await appDb.listDocs("packages");
    res.json({
      items: items.map((d) => ({ ...d.data, id: d.id, createdAt: d.createdAt, updatedAt: d.updatedAt }))
    });
  });
  app.post("/api/billing/packages", requireAdmin, async (req, res) => {
    const b = req.body ?? {};
    const id = sanitizeId(String(b.id || b.name || "pkg"), "pkg");
    const saved = await appDb.upsertDoc("packages", id, { ...b, id });
    res.json({ item: { ...saved.data, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt } });
  });
  app.post("/api/billing/packages/seed", requireAdmin, async (req, res) => {
    const list = Array.isArray((req.body ?? {}).packages) ? req.body.packages : [];
    for (const pkg of list.slice(0, 30)) {
      const id = sanitizeId(String(pkg.id || pkg.name || "pkg"), "pkg");
      await appDb.upsertDoc("packages", id, { ...pkg, id });
    }
    res.json({ count: list.length });
  });
  app.delete("/api/billing/packages/:id", requireAdmin, async (req, res) => {
    await appDb.deleteDoc("packages", sanitizeId(String(req.params.id || ""), "pkg"));
    res.json({ ok: true });
  });
  app.get("/api/billing/config", requireUser, async (_req, res) => {
    const doc = await appDb.getDoc("billingConfig", "default");
    res.json({ item: doc ? { ...doc.data, id: "default", updatedAt: doc.updatedAt } : null });
  });
  app.put("/api/billing/config", requireAdmin, async (req, res) => {
    const b = req.body ?? {};
    const saved = await appDb.upsertDoc("billingConfig", "default", { ...b, id: "default" });
    setRequirePaidAccess(Boolean(b.requirePaidAccess));
    res.json({ item: { ...saved.data, id: "default", updatedAt: saved.updatedAt } });
  });
  app.get("/api/billing/my-subscription", requireUser, async (req, res) => {
    const doc = await appDb.getDoc("subscriptions", req.appUser.uid);
    res.json({ item: doc ? { ...doc.data, uid: doc.id, createdAt: doc.createdAt, updatedAt: doc.updatedAt } : null });
  });
  app.get("/api/billing/subscribers", requireAdmin, async (_req, res) => {
    const users = await appDb.listUsers();
    res.json({
      items: users.map((u) => ({
        uid: u.uid,
        email: u.email,
        teacherName: u.teacherName,
        role: u.role,
        schoolId: u.schoolId,
        schoolName: u.schoolName
      }))
    });
  });
  app.get("/api/billing/subscriptions", requireAdmin, async (_req, res) => {
    const items = await appDb.listDocs("subscriptions");
    res.json({
      items: items.map((d) => ({ ...d.data, uid: d.id, createdAt: d.createdAt, updatedAt: d.updatedAt }))
    });
  });
  app.put("/api/billing/subscriptions/:uid", requireAdmin, async (req, res) => {
    const uid = String(req.params.uid || "");
    const b = req.body ?? {};
    const saved = await appDb.upsertDoc("subscriptions", uid, { ...b, uid });
    syncServerSubscription(toSubSnapshot(uid, saved.data));
    res.json({ item: { ...saved.data, uid, createdAt: saved.createdAt, updatedAt: saved.updatedAt } });
  });
  app.delete("/api/billing/subscriptions/:uid", requireAdmin, async (req, res) => {
    const uid = String(req.params.uid || "");
    await appDb.deleteDoc("subscriptions", uid);
    removeServerSubscription(uid);
    res.json({ ok: true });
  });
  app.get("/api/billing/payments/mine", requireUser, async (req, res) => {
    const items = await appDb.listPayments(req.appUser.uid);
    res.json({
      items: items.map((d) => ({ ...d.data, id: d.id, createdAt: d.createdAt, updatedAt: d.updatedAt }))
    });
  });
  app.get("/api/billing/payments", requireAdmin, async (_req, res) => {
    const items = await appDb.listPayments();
    res.json({
      items: items.map((d) => ({ ...d.data, id: d.id, createdAt: d.createdAt, updatedAt: d.updatedAt }))
    });
  });
  app.post("/api/billing/payments", requireUser, async (req, res) => {
    const user = req.appUser;
    const b = req.body ?? {};
    const id = makeId("pay");
    const schoolId = sanitizeId(String(b.schoolId || user.schoolId), "default-school");
    const saved = await appDb.upsertPayment({
      id,
      userId: user.uid,
      schoolId,
      data: {
        ...b,
        id,
        userId: user.uid,
        userEmail: user.email,
        userName: String(b.userName || user.teacherName).slice(0, 150),
        schoolId,
        status: "pending"
      }
    });
    res.status(201).json({
      item: { ...saved.data, id: saved.id, createdAt: saved.createdAt, updatedAt: saved.updatedAt }
    });
  });
  app.post("/api/billing/payments/:id/approve", requireAdmin, async (req, res) => {
    const id = String(req.params.id || "");
    const existing = await appDb.getPayment(id);
    if (!existing) {
      res.status(404).json({ error: "Payment not found." });
      return;
    }
    const b = req.body ?? {};
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const updatedPay = {
      ...existing.data,
      status: "verified",
      reviewedBy: req.appUser.email,
      reviewedAt: now,
      reviewNote: String(b.reviewNote || "").slice(0, 500)
    };
    await appDb.upsertPayment({
      id,
      userId: existing.userId || String(existing.data.userId || ""),
      schoolId: existing.schoolId || String(existing.data.schoolId || "default-school"),
      data: updatedPay
    });
    if (b.subscription && typeof b.subscription === "object") {
      const subData = b.subscription;
      const subUid = String(subData.uid || existing.userId || existing.data.userId || "");
      if (subUid) {
        const savedSub = await appDb.upsertDoc("subscriptions", subUid, { ...subData, uid: subUid });
        syncServerSubscription(toSubSnapshot(subUid, savedSub.data));
      }
    }
    res.json({ ok: true });
  });
  app.post("/api/billing/payments/:id/reject", requireAdmin, async (req, res) => {
    const id = String(req.params.id || "");
    const existing = await appDb.getPayment(id);
    if (!existing) {
      res.status(404).json({ error: "Payment not found." });
      return;
    }
    const b = req.body ?? {};
    await appDb.upsertPayment({
      id,
      userId: existing.userId || String(existing.data.userId || ""),
      schoolId: existing.schoolId || String(existing.data.schoolId || "default-school"),
      data: {
        ...existing.data,
        status: "rejected",
        reviewedBy: req.appUser.email,
        reviewedAt: (/* @__PURE__ */ new Date()).toISOString(),
        reviewNote: String(b.reviewNote || "Transaction could not be verified.").slice(0, 500)
      }
    });
    res.json({ ok: true });
  });
  app.post("/api/billing/usage", requireUser, async (req, res) => {
    const user = req.appUser;
    const b = req.body ?? {};
    const periodKey = currentPeriodKey();
    await appDb.logUsage({
      id: makeId("use"),
      userId: user.uid,
      periodKey,
      data: {
        userId: user.uid,
        action: b.action === "refine" ? "refine" : "generate",
        docType: String(b.docType || "lesson_plan"),
        framework: b.framework === "OBC" ? "OBC" : "CBC",
        periodKey
      }
    });
    res.json({ ok: true });
  });
  app.get("/api/billing/usage/count", requireUser, async (req, res) => {
    const count = await appDb.countUsage(req.appUser.uid, currentPeriodKey());
    res.json({ count });
  });
}

// server/curriculumDb.ts
import crypto4 from "crypto";
import fs3 from "fs";
import path4 from "path";

// src/data/zambiaCurriculum.ts
var ZAMBIAN_GRADES = [
  { label: "ECE (3\u20135 Years)", level: "Primary" },
  { label: "Grade 1", level: "Primary" },
  { label: "Grade 2", level: "Primary" },
  { label: "Grade 3", level: "Primary" },
  { label: "Grade 4", level: "Primary" },
  { label: "Grade 5", level: "Primary" },
  { label: "Grade 6", level: "Primary" },
  { label: "Grade 7 (ECZ Primary)", level: "Primary" },
  { label: "Form 1 / Grade 8", level: "Junior Secondary" },
  { label: "Form 2 / Grade 9 (ECZ Junior)", level: "Junior Secondary" },
  { label: "Form 3 / Grade 10", level: "Senior Secondary" },
  { label: "Form 4 / Grade 11", level: "Senior Secondary" },
  { label: "Grade 12 (ECZ School Cert)", level: "Senior Secondary" },
  { label: "Form 5 (A-Level)", level: "Senior Secondary" },
  { label: "Form 6 (A-Level)", level: "Senior Secondary" }
];
var SUBJECTS_BY_LEVEL = {
  Primary: [
    "Mathematics",
    "English Language",
    "Integrated Science",
    "Social Studies",
    "Zambian Languages (Icibemba / Cinyanja / Chitonga)",
    "Expressive Arts",
    "Technology Studies",
    "Home Economics",
    "Hospitality Management",
    "Zambian Sign Language"
  ],
  "Junior Secondary": [
    "Mathematics",
    "English Language",
    "Integrated Science",
    "Biology",
    "Chemistry",
    "Physics",
    "Social Studies",
    "Civic Education",
    "Geography",
    "History",
    "Business Studies",
    "Commerce and Principles of Accounts",
    "Computer Studies",
    "Computer Science",
    "Information and Communication Technology",
    "Agricultural Science",
    "Religious Education (2044 / 2046)",
    "Home Economics",
    "Food and Nutrition",
    "Fashion and Fabrics",
    "Hospitality Management",
    "Design and Technology",
    "Physical Education",
    "Art and Design",
    "Music Art",
    "Literature in English",
    "French",
    "Chinese",
    "Travel and Tourism",
    "Zambian Languages (Icibemba / Cinyanja / Chitonga)"
  ],
  "Senior Secondary": [
    "Mathematics",
    "English Language",
    "Civic Education",
    "Biology",
    "Chemistry",
    "Physics",
    "Agricultural Science",
    "Geography",
    "History",
    "Computer Studies",
    "Computer Science",
    "Information and Communication Technology",
    "Business Studies",
    "Accounting",
    "Economics",
    "Commerce and Principles of Accounts",
    "Religious Education (2044 / 2046)",
    "Home Economics",
    "Food and Nutrition",
    "Fashion and Fabrics",
    "Hospitality Management",
    "Design and Technology",
    "Textile Design and Technology",
    "Physical Education",
    "Art and Design",
    "Musical Art",
    "Literature in English",
    "Literature in Zambian Languages",
    "French",
    "Chinese",
    "Travel and Tourism",
    "Zambian Languages (Icibemba / Cinyanja / Chitonga)"
  ]
};
var ZAMBIAN_SUBJECTS = Array.from(
  /* @__PURE__ */ new Set([
    ...SUBJECTS_BY_LEVEL.Primary,
    ...SUBJECTS_BY_LEVEL["Junior Secondary"],
    ...SUBJECTS_BY_LEVEL["Senior Secondary"]
  ])
);
var DEFAULT_TEACHER_PROFILE = {
  teacherName: "Mutale Mwamba",
  tsNumber: "TS-2019-04821",
  employeeNumber: "EMP-2019-1142",
  jobTitle: "Class Teacher",
  schoolName: "Kabulonga Girls Secondary School",
  district: "Lusaka",
  province: "Lusaka",
  department: "Natural Sciences & Mathematics",
  defaultBoys: 26,
  defaultGirls: 28,
  academicYear: "2026",
  currentTerm: "Term 1"
};
var ZAMBIA_SYLLABUS_BANK = [
  // ==================== UNITS FROM MINISTRY SAMPLES ====================
  {
    id: "cdc-mat-p5-rel",
    code: "5.14",
    framework: "OBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Mathematics",
    term: "Term 3",
    topic: "5.14 - Relations and Mappings",
    subTopics: [
      "One-to-many relations using whole numbers up to 100 000",
      "Many-to-one relations and arrow diagrams",
      "Factor-of and multiple-of mappings"
    ],
    specificOutcomes: [
      "5.14.1 - Illustrate one-to-many and many-to-one relations using whole numbers up to 100 000",
      "Classify real-life and numerical relations using arrow diagrams and ordered pairs"
    ],
    competences: ["Logical Reasoning", "Pattern Recognition", "Problem Solving"],
    values: ["Accuracy", "Cooperation"],
    crossCuttingIssues: ["Local Market Numeracy"],
    recommendedAids: ["Chalkboard", "3 charts showing arrow diagrams", "Number cards (2, 3, 4, 6, 8, 12, 24, 36)"]
  },
  {
    id: "cdc-he-p4-sew",
    code: "4.8",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Home Economics",
    term: "Term 3",
    topic: "4.8 Sewing",
    subTopics: [
      "4.8.1 Basic sewing skills"
    ],
    specificOutcomes: [
      "4.8.1.1 Develop the basic sewing skills (threading needle, tying knots, basic stitches)"
    ],
    competences: ["Practical Craftsmanship", "Creativity"],
    values: ["Patience", "Neatness"],
    crossCuttingIssues: ["Entrepreneurship"],
    recommendedAids: ["Simple sewing tools", "Needles, thread, fabric pieces"]
  },
  {
    id: "cdc-he-p4-craft",
    code: "4.9",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Home Economics",
    term: "Term 3",
    topic: "4.9 Crafts",
    subTopics: [
      "4.9.1 Knitting",
      "4.9.2 Crocheting"
    ],
    specificOutcomes: [
      "4.9.1.1 Knit articles using basic knitting stitches and yarn",
      "4.9.2.1 Crochet simple articles skillfully"
    ],
    competences: ["Fine Motor Coordination", "Creative Enterprise"],
    values: ["Diligence", "Thrift"],
    crossCuttingIssues: ["Entrepreneurship"],
    recommendedAids: ["Knitting needles", "Crochet hooks", "Yarn samples"]
  },
  {
    id: "cdc-he-p4-cons",
    code: "4.10",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Home Economics",
    term: "Term 3",
    topic: "4.10 Consumer education",
    subTopics: [
      "4.10.1 Consumer rights and protection"
    ],
    specificOutcomes: [
      "4.10.1.1 Practise consumer rights and protection"
    ],
    competences: ["Financial Literacy", "Critical Thinking"],
    values: ["Honesty", "Informed Decision-Making"],
    crossCuttingIssues: ["Consumer Protection"],
    recommendedAids: ["Sample product packaging", "Role-play shopping props"]
  },
  {
    id: "cdc-he-p5-needle",
    code: "5.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Home Economics",
    term: "Term 3",
    topic: "5.1 Needlework",
    subTopics: [
      "5.1.1 Tools",
      "5.1.2 Measuring cards and safety"
    ],
    specificOutcomes: [
      "5.1.1.1 Use needlework tools correctly",
      "5.1.1.2 Make a measuring card"
    ],
    competences: ["Precision", "Practical Life Skills"],
    values: ["Safety", "Care for tools"],
    crossCuttingIssues: ["Entrepreneurship"],
    recommendedAids: ["Needlework tools kit", "Manila card strips", "Rulers and tape measures"]
  },
  {
    id: "cdc-he-p5-proc",
    code: "5.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Home Economics",
    term: "Term 3",
    topic: "5.2 Processes",
    subTopics: [
      "5.2.1 Stitches",
      "5.2.2 Seams"
    ],
    specificOutcomes: [
      "5.2.1.1 Make samples and articles using different stitches",
      "5.2.2.1 Sew samples of different seams (plain, French, overcast)"
    ],
    competences: ["Garment Construction", "Creativity"],
    values: ["Neatness", "Perseverance"],
    crossCuttingIssues: ["Entrepreneurship"],
    recommendedAids: ["Sample stitch cards", "Fabric pieces, needles, thread, pins"]
  },
  // ==================== PRIMARY (GRADES 1–7) ====================
  {
    id: "cdc-mat-p1-t1",
    code: "CDC-MAT-1.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 1",
    subject: "Mathematics",
    term: "Term 1",
    topic: "Counting, Number Recognition & Place Value (0\u2013100)",
    subTopics: [
      "Counting objects up to 20 and 50 using bottle tops and sticks",
      "Reading and writing numerals 0\u2013100",
      "Comparing sets: more than, fewer than, equal to"
    ],
    specificOutcomes: [
      "Count real objects accurately from 1 to 50",
      "Write numerals 0 to 100 in order",
      "Compare two groups of objects using mathematical language"
    ],
    competences: ["Early Numeracy", "Communication", "Sorting & Classification"],
    values: ["Curiosity", "Cooperation"],
    crossCuttingIssues: ["Inclusive Play"],
    recommendedAids: ["Bottle tops", "Counting sticks", "Number flashcards"]
  },
  {
    id: "cdc-mat-p3-t2",
    code: "CDC-MAT-3.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 3",
    subject: "Mathematics",
    term: "Term 2",
    topic: "Addition, Subtraction & Zambian Money (Ngwee & Kwacha)",
    subTopics: [
      "Addition and subtraction of 3-digit numbers with regrouping",
      "Identifying Zambian coins and notes (K1, K2, K5, K10, K20, K50)",
      "Giving correct change in simple classroom shop role-play"
    ],
    specificOutcomes: [
      "Add and subtract whole numbers up to 999 accurately",
      "Recognise and combine Zambian Kwacha notes and coins",
      "Calculate change from K20 and K50 in shopping role-play"
    ],
    competences: ["Numeracy", "Financial Literacy", "Problem Solving"],
    values: ["Honesty", "Accuracy"],
    crossCuttingIssues: ["Financial Education"],
    recommendedAids: ["Mock ZMW notes & coins", "Empty grocery boxes", "Abacus"]
  },
  {
    id: "cdc-mat-p5-t2",
    code: "CDC-MAT-5.3",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Mathematics",
    term: "Term 2",
    topic: "Measurement: Perimeter, Area, Mass and Time",
    subTopics: [
      "Calculating perimeter and area of rectangles and squares",
      "Measuring mass in grams and kilograms (maize meal bags)",
      "Reading 12-hour and 24-hour clocks and bus timetables"
    ],
    specificOutcomes: [
      "Compute perimeter and area of classroom and garden plots",
      "Convert between grams and kilograms accurately",
      "Calculate elapsed time for local travel schedules"
    ],
    competences: ["Spatial Reasoning", "Practical Measurement", "Numeracy"],
    values: ["Accuracy", "Punctuality"],
    crossCuttingIssues: ["Entrepreneurship", "Agricultural Planning"],
    recommendedAids: ["Metre ruler", "Empty 1kg/2kg packages", "Cardboard clock face"]
  },
  {
    id: "cdc-mat-p6-t1",
    code: "CDC-MAT-6.4",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 6",
    subject: "Mathematics",
    term: "Term 1",
    topic: "Fractions, Decimals and Percentages in Everyday Trade",
    subTopics: [
      "Converting between fractions, decimals, and percentages",
      "Calculating percentage discounts and profit in Kwacha (ZMW)",
      "Solving real-life word problems involving market budgets"
    ],
    specificOutcomes: [
      "Convert common fractions to decimals and percentages accurately",
      "Compute percentage profit, loss, and discount in ZMW transactions",
      "Apply percentages to solve household budgeting problems"
    ],
    competences: ["Numeracy & Problem Solving", "Financial Literacy", "Entrepreneurship"],
    values: ["Honesty in trade", "Precision", "Resourcefulness"],
    crossCuttingIssues: ["Financial Education", "Entrepreneurship"],
    recommendedAids: ["Fraction strips cut from manila paper", "Mock ZMW price tags", "Chalkboard number line"]
  },
  {
    id: "cdc-mat-p7-t3",
    code: "CDC-MAT-7.5",
    framework: "OBC",
    level: "Primary",
    grade: "Grade 7 (ECZ Primary)",
    subject: "Mathematics",
    term: "Term 3",
    topic: "Ratios, Proportions, Data Handling & ECZ Revision",
    subTopics: [
      "Sharing quantities in given ratios (ZMW & harvests)",
      "Interpreting bar charts, pie charts, and line graphs",
      "ECZ Grade 7 Composite problem-solving drills"
    ],
    specificOutcomes: [
      "Divide quantities in given ratios accurately",
      "Extract statistical information from bar and pie charts",
      "Solve multi-step ECZ-style arithmetic questions under timed conditions"
    ],
    competences: ["Data Literacy", "Analytical Thinking", "Exam Readiness"],
    values: ["Fairness", "Perseverance"],
    crossCuttingIssues: ["Financial Literacy"],
    recommendedAids: ["Chart paper graphs", "ECZ Grade 7 past papers"]
  },
  {
    id: "cdc-eng-p2-t1",
    code: "CDC-ENG-2.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 2",
    subject: "English Language",
    term: "Term 1",
    topic: "Phonics, Sight Words & Simple Classroom Sentences",
    subTopics: [
      "Blending consonant-vowel-consonant (CVC) words and digraphs",
      "Reading short picture stories aloud with expression",
      "Writing simple sentences using capital letters and full stops"
    ],
    specificOutcomes: [
      "Blend and segment common English phonics sounds accurately",
      "Read short graded sentences fluently",
      "Construct simple sentences describing family and school objects"
    ],
    competences: ["Early Literacy", "Listening & Speaking", "Confidence"],
    values: ["Politeness", "Patience"],
    crossCuttingIssues: ["Reading Culture"],
    recommendedAids: ["Phonics letter cards", "Picture wall charts", "Storybooks"]
  },
  {
    id: "cdc-eng-p5-t1",
    code: "CDC-ENG-5.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "English Language",
    term: "Term 1",
    topic: "Parts of Speech, Tenses & Guided Paragraph Writing",
    subTopics: [
      "Nouns, pronouns, adjectives, and regular/irregular verbs",
      "Simple present, past, and future tenses",
      "Writing a coherent 2-paragraph narrative about daily life"
    ],
    specificOutcomes: [
      "Identify and use parts of speech correctly in sentences",
      "Rewrite sentences accurately across past, present, and future tenses",
      "Write a well-punctuated paragraph on a familiar Zambian event"
    ],
    competences: ["Communication", "Literacy", "Creative Expression"],
    values: ["Clarity", "Respect"],
    crossCuttingIssues: ["Child Rights", "Environmental Care"],
    recommendedAids: ["Grammar pocket chart", "Sentence strips", "Chalkboard"]
  },
  {
    id: "cdc-eng-p7-t2",
    code: "CDC-ENG-7.1",
    framework: "OBC",
    level: "Primary",
    grade: "Grade 7 (ECZ Primary)",
    subject: "English Language",
    term: "Term 2",
    topic: "Comprehension, Summary and Guided Composition",
    subTopics: [
      "Reading for main ideas and contextual vocabulary",
      "Writing formal letters of request or apology",
      "Correct use of tenses and reported speech"
    ],
    specificOutcomes: [
      "Extract key facts and infer word meanings from a passage",
      "Write a well-structured formal letter with appropriate salutation and sign-off",
      "Transform direct speech sentences into reported speech accurately"
    ],
    competences: ["Effective Communication", "Literacy", "Analytical Reading"],
    values: ["Politeness", "Clarity of expression"],
    crossCuttingIssues: ["Child Rights", "Civic Responsibility"],
    recommendedAids: ["ECZ Grade 7 past paper passages", "Formal letter layout chart", "Flashcards"]
  },
  {
    id: "cdc-sci-p4-t1",
    code: "CDC-SCI-4.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Integrated Science",
    term: "Term 1",
    topic: "Personal Hygiene, Clean Water & Food Groups",
    subTopics: [
      "Handwashing, dental care, and preventing diarrhoeal diseases",
      "Making water safe to drink (boiling and chlorination)",
      "Three Zambian food groups: energy, body-building, protective"
    ],
    specificOutcomes: [
      "Demonstrate proper 6-step handwashing technique",
      "Explain two methods of making drinking water safe at home",
      "Classify local Zambian foods (nshima, beans, rape, groundnuts) by nutrient group"
    ],
    competences: ["Health Literacy", "Practical Life Skills"],
    values: ["Cleanliness", "Self-care"],
    crossCuttingIssues: ["Public Health", "Nutrition"],
    recommendedAids: ["Tippy-tap handwashing station", "Local food samples", "Health posters"]
  },
  {
    id: "cdc-sci-p5-t2",
    code: "CDC-SCI-5.3",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Integrated Science",
    term: "Term 2",
    topic: "Plants, Soil Conservation & Weather Patterns",
    subTopics: [
      "Parts of a flowering plant and seed germination",
      "Types of Zambian soils and preventing soil erosion",
      "Measuring rainfall, wind direction, and temperature"
    ],
    specificOutcomes: [
      "Investigate conditions necessary for bean/maize germination",
      "Identify methods of conserving soil on school slopes",
      "Record daily weather observations using improvised instruments"
    ],
    competences: ["Scientific Observation", "Environmental Stewardship"],
    values: ["Care for nature", "Patience"],
    crossCuttingIssues: ["Climate Change", "Food Security"],
    recommendedAids: ["Bean seeds & damp cotton/soil", "Plastic bottle rain gauge"]
  },
  {
    id: "cdc-sci-p6-t1",
    code: "CDC-SCI-6.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 6",
    subject: "Integrated Science",
    term: "Term 1",
    topic: "The Human Body & Circulatory System",
    subTopics: [
      "Composition and functions of blood",
      "Structure and role of the heart and blood vessels",
      "Effects of exercise and healthy lifestyle on circulation"
    ],
    specificOutcomes: [
      "Identify the major components of blood and state their functions",
      "Trace the path of blood through the heart, lungs, and body",
      "Demonstrate how physical activity affects pulse rate"
    ],
    competences: ["Critical Thinking", "Collaboration", "Health Literacy"],
    values: ["Respect for life", "Personal responsibility", "Curiosity"],
    crossCuttingIssues: ["Health & Wellness", "HIV & AIDS Awareness"],
    recommendedAids: ["Annotated heart chart", "Stopwatch/clock", "Locally made stethoscope model"]
  },
  {
    id: "cdc-sci-p7-t3",
    code: "CDC-SCI-7.4",
    framework: "OBC",
    level: "Primary",
    grade: "Grade 7 (ECZ Primary)",
    subject: "Integrated Science",
    term: "Term 3",
    topic: "Energy, Simple Machines & Solar Power in Zambia",
    subTopics: [
      "Forms of energy and renewable vs non-renewable sources",
      "Levers, pulleys, and inclined planes in daily tools",
      "Solar panels and safe use of household electricity"
    ],
    specificOutcomes: [
      "Classify local energy sources used in urban and rural Zambia",
      "Identify the fulcrum, load, and effort in everyday levers (wheelbarrow, hoe)",
      "State safety rules when using electrical appliances"
    ],
    competences: ["Scientific Inquiry", "Environmental Sustainability"],
    values: ["Safety", "Innovation"],
    crossCuttingIssues: ["Renewable Energy", "Climate Change"],
    recommendedAids: ["Simple lever ruler demo", "Small solar torch", "Safety chart"]
  },
  {
    id: "cdc-sst-p4-t1",
    code: "CDC-SST-4.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Social Studies",
    term: "Term 1",
    topic: "Our District, Provinces & Zambian National Symbols",
    subTopics: [
      "Locating our district and Zambia\u2019s 10 provinces on a map",
      "Meaning of the National Flag, Coat of Arms, and Anthem",
      "Traditional ceremonies across Zambia (Kuomboka, Nc\u2019wala, Mutomboko)"
    ],
    specificOutcomes: [
      "Name all 10 provinces of Zambia and their provincial capitals",
      "Explain the meaning of each colour and symbol on the Zambian flag",
      "Appreciate cultural diversity through Zambia\u2019s traditional ceremonies"
    ],
    competences: ["Citizenship", "Cultural Identity", "Map Literacy"],
    values: ["Patriotism", "Unity in diversity"],
    crossCuttingIssues: ["National Heritage"],
    recommendedAids: ["Map of Zambia", "National Flag & Coat of Arms poster"]
  },
  {
    id: "cdc-sst-p7-t1",
    code: "CDC-SST-7.3",
    framework: "OBC",
    level: "Primary",
    grade: "Grade 7 (ECZ Primary)",
    subject: "Social Studies",
    term: "Term 1",
    topic: "Governance, Transport and Economic Activities in Zambia",
    subTopics: [
      "Arms of Government in Zambia (Executive, Legislature, Judiciary)",
      "Major railway and road corridors (TAZARA, Great North Road)",
      "Copper mining and sustainable agriculture in Zambia"
    ],
    specificOutcomes: [
      "Describe the roles of the Executive, Legislature, and Judiciary",
      "Locate major transport routes and mining towns on a map of Zambia",
      "Explain the importance of diversifying Zambia\u2019s economy beyond copper"
    ],
    competences: ["Citizenship", "Spatial Thinking", "Critical Thinking"],
    values: ["Patriotism", "Integrity", "Environmental Stewardship"],
    crossCuttingIssues: ["Governance & Anti-Corruption", "Climate Change"],
    recommendedAids: ["Wall map of Zambia", "Newspaper clippings on Parliament", "Chalkboard sketch map"]
  },
  {
    id: "cdc-zlang-p5-t1",
    code: "CDC-ZML-5.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 5",
    subject: "Zambian Languages (Icibemba / Cinyanja / Chitonga)",
    term: "Term 1",
    topic: "Standard Orthography, Proverbs & Oral Storytelling",
    subTopics: [
      "Word division and standard Zambian orthography rules",
      "Interpreting traditional proverbs (insoselo / miyambo)",
      "Retelling community folktales with moral lessons"
    ],
    specificOutcomes: [
      "Write words and sentences following official MoE orthography",
      "Explain the moral meaning of 5 common Zambian proverbs",
      "Deliver a short oral story clearly in the local language"
    ],
    competences: ["Bilingual Literacy", "Cultural Heritage", "Communication"],
    values: ["Respect for elders", "Cultural pride"],
    crossCuttingIssues: ["Cultural Preservation"],
    recommendedAids: ["MoE Zambian Language reader", "Proverb flashcards"]
  },
  {
    id: "cdc-exp-p4-t2",
    code: "CDC-EXP-4.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 4",
    subject: "Expressive Arts",
    term: "Term 2",
    topic: "Drawing, Clay Modelling & Traditional Zambian Rhythm",
    subTopics: [
      "Observational drawing using shading and proportion",
      "Shaping clay pots and weaving paper/reed mats",
      "Clapping rhythmic patterns and performing traditional folk songs"
    ],
    specificOutcomes: [
      "Draw and shade common household objects accurately",
      "Mould a simple functional clay vessel using coiling technique",
      "Perform a coordinated traditional song and rhythm in groups"
    ],
    competences: ["Creativity", "Fine Motor Skills", "Collaboration"],
    values: ["Appreciation of art", "Teamwork"],
    crossCuttingIssues: ["Creative Entrepreneurship"],
    recommendedAids: ["Local clay", "Charcoal pencils", "Drums / improvised shakers"]
  },
  {
    id: "cdc-tech-p6-t2",
    code: "CDC-TEC-6.2",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 6",
    subject: "Technology Studies",
    term: "Term 2",
    topic: "Workshop Safety, Isometric Sketching & Basic Structures",
    subTopics: [
      "Safe handling of saws, hammers, and measuring rules",
      "Drawing simple 3D isometric blocks on grid paper",
      "Constructing sturdy bridges using cardboard and wood strips"
    ],
    specificOutcomes: [
      "Demonstrate safe workshop habits and tool storage",
      "Produce neat freehand and ruled isometric sketches",
      "Build and test a model structure for load stability"
    ],
    competences: ["Design Thinking", "Practical Craftsmanship"],
    values: ["Safety consciousness", "Precision"],
    crossCuttingIssues: ["Entrepreneurship", "Safety"],
    recommendedAids: ["Ruler, set square, cardboard strips", "Tool safety poster"]
  },
  {
    id: "cdc-he-p6-t1",
    code: "CDC-HEC-6.1",
    framework: "CBC",
    level: "Primary",
    grade: "Grade 6",
    subject: "Home Economics",
    term: "Term 1",
    topic: "Nutritious Meal Planning & Kitchen Hygiene",
    subTopics: [
      "Planning balanced meals with locally available Zambian foods",
      "Safe food storage and preventing cross-contamination",
      "Basic sewing stitches and repairing school uniforms"
    ],
    specificOutcomes: [
      "Design a 1-day balanced menu for a school-aged child using local foods",
      "Practice hygienic food preparation and kitchen waste disposal",
      "Demonstrate running stitch, backstitch, and button attachment"
    ],
    competences: ["Life Skills", "Health & Nutrition", "Resourcefulness"],
    values: ["Cleanliness", "Thriftiness"],
    crossCuttingIssues: ["Food Security", "Health"],
    recommendedAids: ["Local food charts", "Needle, thread, cloth scraps"]
  },
  // ==================== JUNIOR SECONDARY (GRADES 8–9 / FORMS 1–2) ====================
  {
    id: "cdc-mat-f1-t1",
    code: "CDC-MAT-8.1",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 1 / Grade 8",
    subject: "Mathematics",
    term: "Term 1",
    topic: "Sets, Integers & Number Bases",
    subTopics: [
      "Set notation, union, intersection, and Venn diagrams",
      "Operations with directed numbers (positive and negative integers)",
      "Converting between Base 10 and Base 2 / Base 5"
    ],
    specificOutcomes: [
      "Represent two-set relationships accurately using Venn diagrams",
      "Add, subtract, multiply, and divide negative and positive integers",
      "Convert numbers between denary and binary systems"
    ],
    competences: ["Logical Reasoning", "Abstract Thinking"],
    values: ["Precision", "Orderliness"],
    crossCuttingIssues: ["Computing Foundations"],
    recommendedAids: ["Venn diagram chalkboard templates", "Number line strips"]
  },
  {
    id: "cdc-mat-f2-t2",
    code: "CDC-MAT-9.3",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Mathematics",
    term: "Term 2",
    topic: "Linear Equations, Inequalities and Social Arithmetic",
    subTopics: [
      "Solving linear equations in one variable",
      "Simple and compound interest in ZMW banking",
      "Interpreting electricity (ZESCO) and water utility bills"
    ],
    specificOutcomes: [
      "Solve linear equations and represent inequalities on a number line",
      "Calculate simple interest, hire purchase, and commission in Kwacha",
      "Interpret tiered ZESCO tariff calculations for a household budget"
    ],
    competences: ["Quantitative Reasoning", "Financial Literacy", "Digital & Data Literacy"],
    values: ["Accountability", "Logical persistence"],
    crossCuttingIssues: ["Financial Education", "Energy Conservation"],
    recommendedAids: ["Sample ZESCO prepaid receipt", "Graph chalkboard", "Worked ECZ Grade 9 examples"]
  },
  {
    id: "cdc-mat-f2-t3",
    code: "CDC-MAT-9.5",
    framework: "OBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Mathematics",
    term: "Term 3",
    topic: "Pythagoras Theorem, Mensuration & Matrices",
    subTopics: [
      "Applying Pythagoras theorem to right-angled triangles",
      "Surface area and volume of cylinders and triangular prisms",
      "Addition, subtraction, and scalar multiplication of 2\xD72 matrices"
    ],
    specificOutcomes: [
      "Find unknown sides in right-angled triangles using Pythagoras theorem",
      "Calculate total surface area and volume of cylindrical water tanks",
      "Perform basic operations on 2\xD72 matrices"
    ],
    competences: ["Geometric Reasoning", "Exam Readiness"],
    values: ["Accuracy", "Persistence"],
    crossCuttingIssues: ["Engineering & Construction"],
    recommendedAids: ["Cylindrical tin models", "Set squares", "ECZ Grade 9 Paper 2 drills"]
  },
  {
    id: "cdc-sci-f2-t1",
    code: "CDC-ISC-9.1",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Integrated Science",
    term: "Term 1",
    topic: "Acids, Bases, Salts and Water Conservation",
    subTopics: [
      "Properties of acids and bases using local indicators",
      "Neutralisation reactions in agriculture and health",
      "Purification and conservation of domestic water in Zambia"
    ],
    specificOutcomes: [
      "Classify household substances as acidic, basic, or neutral using hibiscus/litmus indicator",
      "Explain how agricultural lime neutralises acidic soils on Zambian farms",
      "Design a simple sand-and-charcoal water filtration column"
    ],
    competences: ["Scientific Inquiry", "Environmental Sustainability", "Practical Innovation"],
    values: ["Care for the environment", "Safety consciousness"],
    crossCuttingIssues: ["Climate Change & Water Security", "Public Health"],
    recommendedAids: ["Hibiscus flower extract indicator", "Lemon juice, wood ash solution, vinegar", "Cut plastic bottles, sand, charcoal"]
  },
  {
    id: "cdc-sci-f1-t2",
    code: "CDC-ISC-8.3",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 1 / Grade 8",
    subject: "Integrated Science",
    term: "Term 2",
    topic: "Cells, Mixtures & Separation Techniques",
    subTopics: [
      "Plant and animal cell structures and basic microscope care",
      "Filtration, evaporation, simple distillation, and chromatography",
      "Physical vs chemical changes in everyday cooking and rusting"
    ],
    specificOutcomes: [
      "Compare basic structures of plant and animal cells",
      "Select suitable separation methods for mixtures (salt-sand, ink dyes)",
      "Distinguish between reversible physical changes and chemical changes"
    ],
    competences: ["Experimental Design", "Analytical Observation"],
    values: ["Curiosity", "Lab safety"],
    crossCuttingIssues: ["Clean Water & Sanitation"],
    recommendedAids: ["Chalk dust & salt mixture", "Filter paper / clean cloth", "Hibiscus ink strips"]
  },
  {
    id: "cdc-eng-f2-t1",
    code: "CDC-ENG-9.1",
    framework: "OBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "English Language",
    term: "Term 1",
    topic: "Summary Writing, Transformations & Report Composition",
    subTopics: [
      "Extracting relevant points for 100-word ECZ summary tasks",
      "Sentence transformations (active/passive, conditionals, relative clauses)",
      "Writing school reports, notices, and formal letters"
    ],
    specificOutcomes: [
      "Draft concise, accurate summaries within strict word counts",
      "Transform sentences without altering original meaning",
      "Write formal reports following ECZ Grade 9 Paper 1 conventions"
    ],
    competences: ["Academic Literacy", "Precise Communication"],
    values: ["Objectivity", "Clarity"],
    crossCuttingIssues: ["Media Literacy"],
    recommendedAids: ["ECZ Grade 9 past papers", "Sample school report template"]
  },
  {
    id: "cdc-sst-f2-t2",
    code: "CDC-SST-9.2",
    framework: "OBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Social Studies",
    term: "Term 2",
    topic: "Pre-Colonial Kingdoms, Independence & Regional Cooperation",
    subTopics: [
      "Bemba, Lozi, Lunda, and Chewa kingdoms and trade",
      "Nationalist struggle and Zambia\u2019s 1964 Independence",
      "Zambia\u2019s role in SADC, COMESA, and the African Union"
    ],
    specificOutcomes: [
      "Compare political and economic organisation of pre-colonial Zambian kingdoms",
      "Trace key milestones from the Federation to October 24, 1964",
      "Explain benefits of Zambia\u2019s membership in SADC and COMESA"
    ],
    competences: ["Historical Inquiry", "Citizenship", "Regional Awareness"],
    values: ["Patriotism", "Regional solidarity"],
    crossCuttingIssues: ["Peace & Governance"],
    recommendedAids: ["Historical map of Central Africa", "Timeline poster"]
  },
  {
    id: "cdc-cs-f1-t1",
    code: "CDC-CST-8.2",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 1 / Grade 8",
    subject: "Computer Studies",
    term: "Term 1",
    topic: "Computer Hardware, Productivity Tools & Cyber Safety",
    subTopics: [
      "Input, processing, storage, and output devices",
      "Creating formatted documents and simple budget spreadsheets",
      "Digital citizenship, password hygiene, and mobile money safety"
    ],
    specificOutcomes: [
      "Categorise peripheral devices into input, output, and storage",
      "Apply basic spreadsheet formulas (SUM, AVERAGE) to class marks",
      "Demonstrate safe practices to prevent mobile money and phishing scams"
    ],
    competences: ["Digital Literacy", "Cyber Safety", "Problem Solving"],
    values: ["Ethical technology use", "Responsibility"],
    crossCuttingIssues: ["ICT Integration", "Consumer Protection"],
    recommendedAids: ["Labeled hardware diagram chart", "Offline spreadsheet grid cards", "School computer lab"]
  },
  {
    id: "cdc-bus-f2-t1",
    code: "CDC-BUS-9.2",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Business Studies",
    term: "Term 1",
    topic: "Double-Entry Bookkeeping, Cash Books & Entrepreneurship",
    subTopics: [
      "Source documents (receipts, invoices, payment vouchers)",
      "Preparing a Two-Column Cash Book in ZMW",
      "Developing a micro-enterprise business plan"
    ],
    specificOutcomes: [
      "Identify appropriate source documents for cash and credit transactions",
      "Record and balance a two-column cash book in Zambian Kwacha",
      "Outline startup costs and break-even pricing for a school tuck-shop"
    ],
    competences: ["Entrepreneurship", "Financial Record Keeping", "Ethical Business Practice"],
    values: ["Integrity", "Accountability", "Self-reliance"],
    crossCuttingIssues: ["Youth Entrepreneurship", "Financial Inclusion"],
    recommendedAids: ["Sample shop receipts", "Ruled ledger sheets on chalkboard", "ZMW mock currency"]
  },
  {
    id: "cdc-agr-f1-t2",
    code: "CDC-AGR-8.2",
    framework: "CBC",
    level: "Junior Secondary",
    grade: "Form 1 / Grade 8",
    subject: "Agricultural Science",
    term: "Term 2",
    topic: "Vegetable Production, Pests & Poultry Management",
    subTopics: [
      "Preparing nursery beds for rape, tomatoes, and cabbage",
      "Integrated pest and disease control using safe local methods",
      "Housing, feeding, and biosecurity for village and broiler chickens"
    ],
    specificOutcomes: [
      "Establish and manage a school vegetable nursery bed",
      "Identify common garden pests and organic control measures",
      "Design a clean poultry feeding and vaccination schedule"
    ],
    competences: ["Agri-Entrepreneurship", "Practical Husbandry"],
    values: ["Diligence", "Animal welfare"],
    crossCuttingIssues: ["Food Security", "Youth Self-Employment"],
    recommendedAids: ["School garden tools", "Seed packets", "Broiler feed schedule chart"]
  },
  {
    id: "cdc-re-f2-t1",
    code: "CDC-RE-9.1",
    framework: "OBC",
    level: "Junior Secondary",
    grade: "Form 2 / Grade 9 (ECZ Junior)",
    subject: "Religious Education (2044 / 2046)",
    term: "Term 1",
    topic: "Morality, Freedom, Authority & Zambian Traditions",
    subTopics: [
      "Sources of moral values in Christianity, Islam, Hinduism, and Zambian tradition",
      "Responsible use of freedom and respect for legitimate authority",
      "Honesty, forgiveness, and community reconciliation"
    ],
    specificOutcomes: [
      "Compare how different traditions in Zambia teach moral responsibility",
      "Evaluate dilemmas involving peer pressure and personal conscience",
      "Apply principles of reconciliation to everyday school conflicts"
    ],
    competences: ["Ethical Reasoning", "Empathy", "Interfaith Respect"],
    values: ["Integrity", "Tolerance", "Compassion"],
    crossCuttingIssues: ["Peace Education", "Social Cohesion"],
    recommendedAids: ["Case study cards", "Scriptural comparison table"]
  },
  // ==================== SENIOR SECONDARY (GRADES 10–12 / FORMS 3–4) ====================
  {
    id: "cdc-mat-s3-t1",
    code: "CDC-MAT-10.2",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 3 / Grade 10",
    subject: "Mathematics",
    term: "Term 1",
    topic: "Quadratic Equations, Functions & Coordinate Geometry",
    subTopics: [
      "Factorisation, completing the square, and the quadratic formula",
      "Sketching parabolas and finding turning points",
      "Gradient, midpoint, and equation of a straight line"
    ],
    specificOutcomes: [
      "Solve quadratic equations by factorisation and formula to 2 decimal places",
      "Determine the gradient and equation of perpendicular and parallel lines",
      "Interpret maximum/minimum values in quadratic word problems"
    ],
    competences: ["Algebraic Fluency", "Graphical Interpretation"],
    values: ["Logical precision", "Perseverance"],
    crossCuttingIssues: ["Engineering & Economics"],
    recommendedAids: ["Graph board", "ECZ Past Paper 1 & 2 worked sets"]
  },
  {
    id: "cdc-mat-s12-t2",
    code: "CDC-MAT-12.3",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "Mathematics",
    term: "Term 2",
    topic: "Trigonometry, Vectors, Earth Geometry & Introduction to Calculus",
    subTopics: [
      "Sine rule, cosine rule, and three-figure bearings",
      "Column vectors and geometric vector proofs",
      "Distances along parallels of latitude and meridians; basic differentiation"
    ],
    specificOutcomes: [
      "Solve triangle and bearing problems using sine and cosine rules",
      "Calculate nautical-mile and kilometre distances on the Earth\u2019s surface",
      "Differentiate polynomial expressions to find gradients and stationary points"
    ],
    competences: ["Advanced Quantitative Reasoning", "ECZ Exam Mastery"],
    values: ["Rigour", "Self-discipline"],
    crossCuttingIssues: ["Navigation & Aviation"],
    recommendedAids: ["Globe / Chalkboard sphere", "ECZ 4024 Syllabus formula sheet"]
  },
  {
    id: "cdc-eng-s12-t1",
    code: "CDC-ENG-12.1",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "English Language",
    term: "Term 1",
    topic: "ECZ Paper 1 & 2 Mastery: Situational Writing, Lexis & Summary",
    subTopics: [
      "Writing speeches, reports, articles, and official memoranda",
      "Advanced comprehension inference and contextual vocabulary (Lexis)",
      "Structured note-making and prose summary within 140 words"
    ],
    specificOutcomes: [
      "Produce register-appropriate situational compositions for ECZ Paper 1",
      "Analyse tone, implied meaning, and vocabulary in unseen passages",
      "Synthesise key points into coherent summary prose within word limits"
    ],
    competences: ["Academic Writing", "Critical Reading", "Rhetorical Clarity"],
    values: ["Truthfulness", "Intellectual rigour"],
    crossCuttingIssues: ["Media & Civic Discourse"],
    recommendedAids: ["ECZ English 1121 Examiner Reports", "Model situational essays"]
  },
  {
    id: "cdc-civic-g12-t1",
    code: "CDC-CIV-12.1",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "Civic Education",
    term: "Term 1",
    topic: "The Zambian Constitution, Human Rights & Rule of Law",
    subTopics: [
      "Structure and supremacy of the Constitution of Zambia",
      "Bill of Rights and enforcement mechanisms",
      "Role of the Electoral Commission of Zambia (ECZ) and ACC"
    ],
    specificOutcomes: [
      "Analyse the process of constitutional amendment and supremacy",
      "Evaluate how fundamental human rights are protected and limited under law",
      "Discuss citizens\u2019 civic duties in promoting transparent elections"
    ],
    competences: ["Civic Engagement", "Ethical Reasoning", "Critical Debate"],
    values: ["Justice", "Patriotism", "Respect for Human Dignity"],
    crossCuttingIssues: ["Human Rights", "Anti-Corruption", "Gender Equality"],
    recommendedAids: ["Extracts from Constitution of Zambia", "Case study debate cards", "ECZ Paper 2 rubric"]
  },
  {
    id: "cdc-civic-g11-t2",
    code: "CDC-CIV-11.3",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 4 / Grade 11",
    subject: "Civic Education",
    term: "Term 2",
    topic: "Development Planning, Family Law & Gender Equity",
    subTopics: [
      "Zambia\u2019s Eighth National Development Plan (8NDP) and Vision 2030",
      "Intestate Succession Act and protection against GBV",
      "Substance abuse prevention and youth civic participation"
    ],
    specificOutcomes: [
      "Evaluate how national development plans target economic diversification",
      "Explain property inheritance rights under Zambian statutory and customary law",
      "Propose school-level initiatives to combat substance abuse and GBV"
    ],
    competences: ["Policy Literacy", "Legal Awareness", "Advocacy"],
    values: ["Equality", "Compassion", "Responsibility"],
    crossCuttingIssues: ["Gender Equality", "Public Health"],
    recommendedAids: ["Intestate Succession summary chart", "8NDP overview brief"]
  },
  {
    id: "cdc-bio-g11-t2",
    code: "CDC-BIO-11.2",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 4 / Grade 11",
    subject: "Biology",
    term: "Term 2",
    topic: "Photosynthesis, Plant Transport & Soil Fertility",
    subTopics: [
      "Leaf structure and adaptations for photosynthesis",
      "Xylem and phloem transport mechanisms",
      "Mineral nutrition and crop rotation in Zambian farming"
    ],
    specificOutcomes: [
      "Investigate factors necessary for photosynthesis (light, CO2, chlorophyll)",
      "Compare transport of water in xylem with translocation in phloem",
      "Relate nitrogen-fixing legumes (groundnuts/soya) to soil fertility"
    ],
    competences: ["Experimental Design", "Agricultural Application", "Scientific Communication"],
    values: ["Stewardship of land", "Scientific integrity"],
    crossCuttingIssues: ["Food Security", "Climate-Smart Agriculture"],
    recommendedAids: ["Variegated hibiscus leaves", "Iodine solution & methylated spirit", "Local maize and groundnut roots"]
  },
  {
    id: "cdc-bio-g12-t1",
    code: "CDC-BIO-12.1",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "Biology",
    term: "Term 1",
    topic: "Homeostasis, Genetics & Ecology of Zambian Ecosystems",
    subTopics: [
      "Blood glucose regulation, osmoregulation, and kidney function",
      "Monohybrid inheritance, blood groups, and sickle-cell anaemia",
      "Food webs, nitrogen cycle, and conservation in Kafue/Luangwa parks"
    ],
    specificOutcomes: [
      "Explain negative feedback in thermoregulation and blood sugar control",
      "Construct genetic diagrams for autosomal and sex-linked traits",
      "Analyse human impacts on Zambian wetland and woodland ecosystems"
    ],
    competences: ["Scientific Reasoning", "Ecological Literacy"],
    values: ["Biodiversity conservation", "Empathy"],
    crossCuttingIssues: ["Climate Change", "Genetic Health"],
    recommendedAids: ["Nephron & kidney model chart", "Punnett square boards", "ECZ 5090 Paper 3 practical notes"]
  },
  {
    id: "cdc-agri-g10-t1",
    code: "CDC-AGR-10.1",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 3 / Grade 10",
    subject: "Agricultural Science",
    term: "Term 1",
    topic: "Conservation Farming & Soil Management",
    subTopics: [
      "Soil profile, texture, and pH testing",
      "Minimum tillage, ripping, and pot-holing techniques",
      "Composting and organic manure preparation"
    ],
    specificOutcomes: [
      "Determine soil texture by feel and sedimentation method",
      "Explain why minimum tillage preserves moisture during dry spells",
      "Design a school garden compost pit using local organic matter"
    ],
    competences: ["Agri-Entrepreneurship", "Climate Resilience", "Hands-on Practical Skills"],
    values: ["Diligence", "Sustainability"],
    crossCuttingIssues: ["Climate Change Adaptation", "Entrepreneurship"],
    recommendedAids: ["Soil samples (sandy, loam, clay)", "Glass jars and water", "School garden plot & hoe"]
  },
  {
    id: "cdc-chem-g12-t2",
    code: "CDC-CHE-12.3",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "Chemistry",
    term: "Term 2",
    topic: "Stoichiometry, Mole Concept & Extraction of Copper",
    subTopics: [
      "Molar mass, empirical formula, and reacting masses",
      "Concentration of solutions (mol/dm\xB3) and titration",
      "Froth flotation, smelting, and electrolytic refining of Zambian copper"
    ],
    specificOutcomes: [
      "Calculate reacting masses and volumes of gases at r.t.p.",
      "Perform acid-base titration calculations accurately",
      "Describe the extraction and purification of copper from chalcopyrite in Zambia"
    ],
    competences: ["Quantitative Analysis", "Industrial Chemistry Literacy", "Laboratory Precision"],
    values: ["Accuracy", "Industrial awareness"],
    crossCuttingIssues: ["Environmental Impact of Mining", "Safety in Labs"],
    recommendedAids: ["Periodic table chart", "Copper ore / wire samples", "Burette & pipette demonstration setup"]
  },
  {
    id: "cdc-chem-g10-t1",
    code: "CDC-CHE-10.1",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 3 / Grade 10",
    subject: "Chemistry",
    term: "Term 1",
    topic: "Atomic Structure, Chemical Bonding & Periodic Trends",
    subTopics: [
      "Sub-atomic particles, electron configurations, and isotopes",
      "Ionic, covalent, and metallic bonding structures",
      "Reactivity trends in Group I Alkali Metals and Group VII Halogens"
    ],
    specificOutcomes: [
      "Draw dot-and-cross diagrams for ionic and covalent compounds",
      "Relate bonding structure to melting point and electrical conductivity",
      "Predict displacement reactions among halogens"
    ],
    competences: ["Conceptual Modelling", "Scientific Explanation"],
    values: ["Curiosity", "Lab Safety"],
    crossCuttingIssues: ["Industrial Materials"],
    recommendedAids: ["Periodic Table wall chart", "Bottle-top atomic models"]
  },
  {
    id: "cdc-phy-g11-t1",
    code: "CDC-PHY-11.2",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 4 / Grade 11",
    subject: "Physics",
    term: "Term 1",
    topic: "Mechanics: Motion, Forces, Work, Energy & Power",
    subTopics: [
      "Distance-time and velocity-time graphs",
      "Newton\u2019s laws of motion and friction",
      "Hydroelectric power generation (Kariba & Kafue Gorge)"
    ],
    specificOutcomes: [
      "Calculate acceleration and displacement from velocity-time graphs",
      "Apply F = ma to solve practical force problems",
      "Trace energy conversions in Zambia\u2019s hydroelectric power stations"
    ],
    competences: ["Quantitative Problem Solving", "Engineering Literacy"],
    values: ["Safety", "Precision"],
    crossCuttingIssues: ["Renewable Energy", "Infrastructure"],
    recommendedAids: ["Ticker-tape / stopwatch demo", "Spring balance & wooden blocks", "Kariba Dam energy flow chart"]
  },
  {
    id: "cdc-phy-g12-t2",
    code: "CDC-PHY-12.3",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "Physics",
    term: "Term 2",
    topic: "Electricity, Electromagnetism & Nuclear Physics",
    subTopics: [
      "Ohm\u2019s law, series/parallel resistors, and domestic wiring safety",
      "Electromagnetic induction and ZESCO step-up/step-down transformers",
      "Radioactive decay, half-life, and medical/industrial uses"
    ],
    specificOutcomes: [
      "Calculate combined resistance, current, and electrical energy cost in kWh",
      "Explain how transformers reduce power loss in national transmission lines",
      "Compute remaining activity using half-life graphs and equations"
    ],
    competences: ["Analytical Problem Solving", "Safety & Energy Literacy"],
    values: ["Electrical safety", "Accuracy"],
    crossCuttingIssues: ["Energy Efficiency", "Radiation Safety"],
    recommendedAids: ["Circuit kit / 3-pin plug diagram", "Transformer schematic", "ECZ 5054 Past Papers"]
  },
  {
    id: "cdc-geo-g11-t1",
    code: "CDC-GEO-11.1",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Form 4 / Grade 11",
    subject: "Geography",
    term: "Term 1",
    topic: "Map Reading, Drainage Basins & Climate of Zambia",
    subTopics: [
      "Four- and six-figure grid references and contour interpretation",
      "Zambezi, Kafue, and Luangwa drainage systems",
      "Impact of El Ni\xF1o droughts and seasonal rainfall shifts in Zambia"
    ],
    specificOutcomes: [
      "Determine gradients and cross-sections from 1:50,000 survey maps",
      "Identify major river basins and wetlands (Bangweulu, Kafue Flats)",
      "Evaluate adaptation strategies for rainfall variability in Zambia"
    ],
    competences: ["Spatial Analysis", "Environmental Awareness"],
    values: ["Conservation", "Global citizenship"],
    crossCuttingIssues: ["Climate Change", "Disaster Risk Reduction"],
    recommendedAids: ["1:50,000 Zambian Survey Map extract", "Atlas of Zambia", "String & ruler"]
  },
  {
    id: "cdc-his-g12-t1",
    code: "CDC-HIS-12.1",
    framework: "OBC",
    level: "Senior Secondary",
    grade: "Grade 12 (ECZ School Cert)",
    subject: "History",
    term: "Term 1",
    topic: "Colonial Rule, Federation & Road to Zambian Independence",
    subTopics: [
      "BSAC administration, hut tax, and migrant labour on the Copperbelt",
      "Formation of African Welfare Societies, ANC, and UNIP",
      "Cha-Cha-Cha campaign and the 1964 Independence Constitution"
    ],
    specificOutcomes: [
      "Analyse socio-economic effects of colonial taxation and labour migration",
      "Compare strategies of ANC and UNIP in opposing the Central African Federation",
      "Evaluate key constitutional conferences leading to October 1964"
    ],
    competences: ["Historical Argumentation", "Source Evaluation"],
    values: ["Patriotism", "Sacrifice", "Civic pride"],
    crossCuttingIssues: ["Human Rights", "National Unity"],
    recommendedAids: ["Primary historical speeches", "Chronology wall chart"]
  },
  {
    id: "cdc-cs-g11-t1",
    code: "CDC-CST-11.1",
    framework: "CBC",
    level: "Senior Secondary",
    grade: "Form 4 / Grade 11",
    subject: "Computer Studies",
    term: "Term 1",
    topic: "Algorithms, Flowcharts, Logic Gates & Databases",
    subTopics: [
      "Designing flowcharts and pseudocode with loops and selection",
      "Truth tables for AND, OR, NOT, NAND, and NOR logic gates",
      "Relational database tables, primary keys, and simple SQL queries"
    ],
    specificOutcomes: [
      "Trace and debug pseudocode algorithms using trace tables",
      "Construct truth tables for combined logic gate circuits",
      "Design a normalised student records database table with primary keys"
    ],
    competences: ["Computational Thinking", "Logical Design", "Data Management"],
    values: ["Accuracy", "Ethical data stewardship"],
    crossCuttingIssues: ["Digital Transformation"],
    recommendedAids: ["Logic gate flashcards", "Algorithm trace worksheets"]
  }
];
var SUBJECT_TOPIC_TEMPLATES = {
  Mathematics: [
    {
      topic: "Number Operations, Fractions, Decimals & Percentages",
      subTopics: [
        "Operations with fractions and decimals",
        "Percentage profit, loss, and discounts in ZMW",
        "Ratio, proportion, and rate problems"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Algebraic Expressions, Linear Equations & Inequalities",
      subTopics: [
        "Simplifying algebraic expressions and substitution",
        "Solving linear equations in one variable",
        "Representing inequalities on a number line"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Geometry, Mensuration & Statistics",
      subTopics: [
        "Angles, triangles, and properties of polygons",
        "Perimeter, area, and volume of prisms and cylinders",
        "Mean, median, mode, and interpreting statistical graphs"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "English Language": [
    {
      topic: "Listening, Speaking & Oral Communication",
      subTopics: [
        "Polite requests, debates, and public speaking",
        "Listening comprehension and note-taking",
        "Pronunciation, stress, and intonation patterns"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Reading Comprehension, Summary & Grammar Structure",
      subTopics: [
        "Skimming, scanning, and contextual vocabulary",
        "Active/passive voice and direct/reported speech",
        "Summary writing within word limits"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Functional & Creative Composition Writing",
      subTopics: [
        "Formal letters, reports, and speech writing",
        "Narrative and descriptive essays",
        "Editing punctuation, cohesion, and paragraphing"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Integrated Science": [
    {
      topic: "Human Health, Body Systems & Disease Prevention",
      subTopics: [
        "Circulatory and respiratory systems",
        "Balanced nutrition and deficiency diseases",
        "Waterborne diseases and hygiene in the community"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Matter, Acids, Bases & Mixtures",
      subTopics: [
        "States of matter and separation techniques",
        "Acids, bases, and locally made plant indicators",
        "Clean water filtration and conservation"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Energy, Light, Electricity & Conservation",
      subTopics: [
        "Sources of energy and ZESCO safety",
        "Simple series and parallel circuits",
        "Reflection and refraction of light"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Social Studies": [
    {
      topic: "Governance, Zambian Constitution & Citizenship",
      subTopics: [
        "Arms of Government in Zambia",
        "National symbols, values, and civic responsibilities",
        "Local councils and community leadership"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Geography, Climate & Natural Resources of Zambia",
      subTopics: [
        "Provinces, rivers, and major landforms of Zambia",
        "Farming, forestry, and wildlife conservation",
        "Transport corridors and regional trade (SADC / COMESA)"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Zambian Heritage, Independence & Economic Diversification",
      subTopics: [
        "Pre-colonial kingdoms and traditional ceremonies",
        "Journey to Zambia\u2019s 1964 Independence",
        "Agriculture, tourism, and mining sustainability"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  "Civic Education": [
    {
      topic: "Constitution, Human Rights & Rule of Law",
      subTopics: [
        "Supremacy and history of the Zambian Constitution",
        "Fundamental rights and duties of citizens",
        "Anti-corruption institutions (ACC) and electoral integrity"
      ],
      term: "Term 1",
      framework: "OBC"
    },
    {
      topic: "Economic Development, Legal System & Global Issues",
      subTopics: [
        "Family law, children\u2019s rights, and gender equity",
        "Zambia\u2019s national development plans and poverty reduction",
        "Environmental sustainability and peace education"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Civil Society, Media & International Organisations",
      subTopics: [
        "Role of NGOs, trade unions, and free media in democracy",
        "Zambia\u2019s participation in UN, AU, and SADC",
        "ECZ Civic Education Paper 1 & 2 essay preparation"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  Biology: [
    {
      topic: "Cell Structure, Enzymes & Plant Nutrition",
      subTopics: [
        "Plant and animal cell ultrastructure",
        "Diffusion, osmosis, and active transport",
        "Leaf adaptations and photosynthesis experiments"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Human Physiology, Immunity & Genetics",
      subTopics: [
        "Digestion, respiration, and excretion",
        "Blood groups, immunity, and malaria prevention",
        "Monohybrid inheritance and variation"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Ecology, Population Dynamics & Conservation",
      subTopics: [
        "Food chains, energy flow, and nutrient cycles",
        "Human impact on Zambian forests and rivers",
        "ECZ Biology practical food-test & microscopy drills"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  Chemistry: [
    {
      topic: "Atomic Structure, Bonding & Periodic Table",
      subTopics: [
        "Protons, neutrons, electrons, and isotopes",
        "Ionic, covalent, and metallic bonding",
        "Trends in Group I, VII, and Transition Metals (Copper)"
      ],
      term: "Term 1",
      framework: "OBC"
    },
    {
      topic: "Stoichiometry, Acids/Bases & Industrial Metals",
      subTopics: [
        "Mole calculations and volumetric titration",
        "Preparation of soluble and insoluble salts",
        "Extraction and refining of copper in Zambia"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Rates of Reaction, Energetics & Organic Chemistry",
      subTopics: [
        "Factors affecting rate of chemical reactions",
        "Alkanes, alkenes, alcohols, and polymers",
        "Qualitative ion tests for ECZ Paper 3"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  Physics: [
    {
      topic: "Measurements, Kinematics & Dynamics",
      subTopics: [
        "Vernier calipers, density, and scalar/vector quantities",
        "Velocity-time graphs and equations of motion",
        "Work, energy, power, and Zambian hydroelectricity"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Waves, Optics, Electricity & Magnetism",
      subTopics: [
        "Sound waves and electromagnetic spectrum",
        "Ohm\u2019s law, electrical power, and domestic wiring",
        "Electromagnetic induction and transformers"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Thermal Physics, Electronics & Radioactivity",
      subTopics: [
        "Specific heat capacity and latent heat",
        "Logic gates, diodes, and CRO basics",
        "Nuclear radiation, half-life, and safety precautions"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  "Agricultural Science": [
    {
      topic: "Soil Science & Conservation Farming",
      subTopics: [
        "Soil composition, texture, and pH management",
        "Minimum tillage and basin/pot-holing methods",
        "Composting and organic fertility management"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Crop & Livestock Production in Zambia",
      subTopics: [
        "Maize, groundnut, and vegetable husbandry",
        "Poultry and goat management and disease control",
        "Farm budgeting and agricultural marketing"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Farm Structures, Agroforestry & Agribusiness",
      subTopics: [
        "Grain storage (cribs/hermetic bags) and water harvesting",
        "Agroforestry and climate resilience",
        "Enterprise gross-margin accounting in ZMW"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Computer Studies": [
    {
      topic: "Computer Systems, Software & Productivity",
      subTopics: [
        "Hardware components and operating systems",
        "Word processing and spreadsheet formulas",
        "File management and troubleshooting"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Networking, Algorithms & Cyber Safety",
      subTopics: [
        "LAN/WAN topologies and internet communication",
        "Flowcharts, pseudocode, and basic logic",
        "Data privacy and mobile money fraud prevention"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Databases, Programming & ICT Project",
      subTopics: [
        "Relational tables, forms, and queries",
        "Writing structured code with loops and arrays",
        "Ethical and social impacts of automation"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Business Studies": [
    {
      topic: "Commerce, Entrepreneurship & Banking",
      subTopics: [
        "Aids to trade and Zambian retail/wholesale channels",
        "Writing a micro-enterprise business plan",
        "Commercial banks, mobile money, and PACRA registration"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Bookkeeping & Final Accounts",
      subTopics: [
        "Source documents and books of original entry",
        "Two-column and three-column cash books in ZMW",
        "Trial balance and simple trading profit & loss account"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Marketing, Insurance & International Trade",
      subTopics: [
        "Market research and pricing strategies",
        "Principles of insurance and ZRA tax basics",
        "Imports, exports, and balance of trade"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Religious Education (2044 / 2046)": [
    {
      topic: "Moral Values, Leadership & Community Service",
      subTopics: [
        "Christian, Zambian traditional, and other perspectives on leadership",
        "Justice, reconciliation, and integrity",
        "Care for the vulnerable in society"
      ],
      term: "Term 1",
      framework: "OBC"
    },
    {
      topic: "Family Life, Work & Decision Making",
      subTopics: [
        "Marriage, family responsibilities, and respect",
        "Dignity of work and leisure",
        "Conscience and moral choices in modern Zambia"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Suffering, Hope & Interfaith Dialogue",
      subTopics: [
        "Responses to suffering, illness, and bereavement",
        "Cooperation among religious groups in Zambia",
        "ECZ 2044/2046 structured essay practice"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  Geography: [
    {
      topic: "Map Work, Weathering & Drainage Systems",
      subTopics: [
        "1:50,000 Zambian topographical map interpretation",
        "River erosion, deposition, and Zambezi/Kafue basins",
        "Climate patterns and rainfall variability"
      ],
      term: "Term 1",
      framework: "OBC"
    },
    {
      topic: "Population, Settlement, Mining & Tourism",
      subTopics: [
        "Urbanisation in Lusaka and Copperbelt towns",
        "Sustainable copper mining and energy resources",
        "Eco-tourism in Victoria Falls and national parks"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Agriculture, Forestry & Fieldwork Project",
      subTopics: [
        "Commercial vs smallholder farming in Zambia",
        "Deforestation, charcoal burning, and reforestation",
        "Geographical fieldwork data collection & graphs"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  History: [
    {
      topic: "Pre-Colonial Kingdoms & Early Societies of Central Africa",
      subTopics: [
        "Iron Age communities and Ingombe Ilede trade",
        "Bemba, Lozi, Lunda, and Chewa political organisation",
        "Long-distance trade routes"
      ],
      term: "Term 1",
      framework: "OBC"
    },
    {
      topic: "Colonial Rule, Federation & Zambian Independence",
      subTopics: [
        "BSAC rule and taxation in Northern Rhodesia",
        "Resistance to the Central African Federation",
        "UNIP, ANC, and the road to October 1964 Independence"
      ],
      term: "Term 2",
      framework: "OBC"
    },
    {
      topic: "Post-Independence Zambia & Southern African Liberation",
      subTopics: [
        "Frontline States and Zambia\u2019s support for regional liberation",
        "One-party state to 1991 multi-party democracy",
        "ECZ History essay structuring and source analysis"
      ],
      term: "Term 3",
      framework: "OBC"
    }
  ],
  "Home Economics": [
    {
      topic: "Food, Nutrition & Meal Planning",
      subTopics: [
        "Balanced diets using locally grown Zambian foods",
        "Food preservation and kitchen hygiene",
        "Meal planning for children and expectant mothers"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Textiles, Clothing & Home Management",
      subTopics: [
        "Basic stitches, seams, and garment repair",
        "Household budgeting and consumer choices",
        "Safety and sanitation in the home"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Laundry, Child Care & Craft Entrepreneurship",
      subTopics: [
        "Stain removal and care of cotton and synthetic fabrics",
        "Immunisation, growth monitoring, and child safety",
        "Costing baked goods and sewn crafts in ZMW"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Expressive Arts": [
    {
      topic: "Drawing, Craft & Zambian Cultural Patterns",
      subTopics: [
        "Lines, shading, and perspective drawing",
        "Basketry, clay pottery, and local craft materials",
        "Traditional Zambian rhythms, songs, and dances"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Music Notation, Drama & Physical Movement",
      subTopics: [
        "Solfa notation and composing short school songs",
        "Role-play drama on community health and unity",
        "Athletics, ball games, and warm-up safety"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Poster Design, Tie-Dye & Creative Showcase",
      subTopics: [
        "Lettering and environmental awareness posters",
        "Tie-dye fabric patterns using local dyes",
        "End-of-year school cultural exhibition"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Technology Studies": [
    {
      topic: "Design Process, Tools & Basic Structures",
      subTopics: [
        "Workshop safety and hand tool care",
        "Isometric sketching and measuring",
        "Building simple wooden or paper-board models"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Materials, Fasteners & Simple Mechanisms",
      subTopics: [
        "Properties of local timber, metals, and plastics",
        "Joining wood using nails, screws, and PVA glue",
        "Levers, gears, and simple mechanical toys"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Basic Electricity, ICT Typing & Project Making",
      subTopics: [
        "Simple battery-powered buzzer or torch circuit",
        "Keyboarding and creating simple classroom flyers",
        "Finishing and evaluating a practical artifact"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ],
  "Zambian Languages (Icibemba / Cinyanja / Chitonga)": [
    {
      topic: "Reading Comprehension, Proverbs & Oral Tradition",
      subTopics: [
        "Orthography and standard spelling rules",
        "Zambian proverbs (insoselo / miyambo) and folktales",
        "Formal greetings, dialogue, and cultural etiquette"
      ],
      term: "Term 1",
      framework: "CBC"
    },
    {
      topic: "Grammar, Translation & Composition",
      subTopics: [
        "Noun classes and verb conjugation",
        "Writing friendly and official letters in Zambian languages",
        "Summary and cultural essay writing"
      ],
      term: "Term 2",
      framework: "CBC"
    },
    {
      topic: "Literature, Praise Poetry & Cultural Ceremonies",
      subTopics: [
        "Analysing traditional songs and praise poetry",
        "Translating short notices between English and local language",
        "Descriptive writing on Zambian ceremonies"
      ],
      term: "Term 3",
      framework: "CBC"
    }
  ]
};
var ALL_AVAILABLE_SYLLABUS_UNITS = (() => {
  const merged = [...ZAMBIA_SYLLABUS_BANK];
  let idx = 1;
  for (const [subject, templates] of Object.entries(SUBJECT_TOPIC_TEMPLATES)) {
    for (const tpl of templates) {
      const exists = merged.some(
        (u) => u.subject === subject && u.topic.toLowerCase() === tpl.topic.toLowerCase()
      );
      if (!exists) {
        const level = SUBJECTS_BY_LEVEL.Primary.includes(subject) ? "Primary" : SUBJECTS_BY_LEVEL["Junior Secondary"].includes(subject) ? "Junior Secondary" : "Senior Secondary";
        const grade = level === "Primary" ? "Grade 6" : level === "Junior Secondary" ? "Form 2 / Grade 9 (ECZ Junior)" : "Form 4 / Grade 11";
        merged.push({
          id: `cdc-gen-${idx++}`,
          code: `CDC-${subject.slice(0, 3).toUpperCase()}-${tpl.term.replace("Term ", "T")}`,
          framework: tpl.framework,
          level,
          grade,
          subject,
          term: tpl.term,
          topic: tpl.topic,
          subTopics: tpl.subTopics,
          specificOutcomes: tpl.subTopics.map(
            (sub) => `Explain and apply ${sub.toLowerCase()} in practical classroom and Zambian contexts`
          ),
          competences: ["Critical Thinking", "Communication", "Practical Application"],
          values: ["Responsibility", "Accuracy"],
          crossCuttingIssues: ["Zambian Context", "Life Skills"],
          recommendedAids: ["CDC Syllabus Guide", "Chalkboard charts", "Locally sourced materials"]
        });
      }
    }
  }
  return merged;
})();
var INITIAL_SAVED_DOCUMENTS = [
  {
    id: "sample-lesson-g5-math",
    type: "lesson_plan",
    title: "5.14 - Relations and Mappings (Grade 5)",
    subject: "Mathematics",
    grade: "Grade 5",
    framework: "OBC",
    createdAt: "2026-02-10T08:15:00.000Z",
    updatedAt: "2026-02-10T08:15:00.000Z",
    content: {
      kind: "lesson_plan",
      schoolName: "Kabulonga Girls Secondary School",
      teacherName: "Mutale Mwamba",
      date: "2026-02-12",
      time: "08:00 hrs",
      grade: "Grade 5",
      subject: "Mathematics",
      framework: "OBC",
      durationMinutes: 40,
      noOfPupils: "54 (26 Boys, 28 Girls)",
      topic: "5.14 - RELATIONS AND MAPPINGS",
      subTopic: "One-to-many and many-to-one relations",
      learningOutcomes: [
        '1. Learners should illustrate one-to-many and many-to-one relations using whole numbers up to 100 000, including "is a factor of" and "is a multiple of" relations.'
      ],
      learningObjective: "5.14.1 - Illustrate one-to-many and many-to-one relations.",
      lessonGoal: "By the end of this lesson, learners will correctly classify and illustrate one-to-many and many-to-one relations using arrow diagrams and ordered pairs for whole numbers up to 100 000.",
      rationale: "Relations and mappings help learners see how numbers and real-life things connect \u2014 one mother and her children, many miners and one shaft. This lesson prepares learners for functions and algebra later using explanation, demonstration, think-pair-share, and guided practice.",
      prerequisiteKnowledge: "Learners should already know factors and multiples of whole numbers up to 100 000 and how to read simple arrow diagrams.",
      references: "Grade 5 Mathematics Pupil\u2019s Book (OBC); Grade 5 Mathematics Teacher\u2019s Guide; Ministry of Education Syllabus 5.14.",
      textbookReferences: "Grade 5 Mathematics Pupil\u2019s Book - Relations and Mappings, Pages: 88-93",
      teachingAids: "Chalkboard, chalk, ruler, 3 charts showing arrow diagrams, 15 number cards (2, 3, 4, 6, 8, 12, 24, 36), exercise books.",
      steps: [
        {
          contentStage: "INTRODUCTION",
          durationMinutes: 4,
          teacherActivity: 'Write "Mother \u2192 Chanda, Mutale, Bwalya" on the board and ask: "How many mothers? How many children?" Recap factors and multiples briefly. Write the date and topic: RELATIONS AND MAPPINGS.',
          learnersActivity: "Learners listen, respond to questions, and engage with the introduction.",
          method: "Question & Answer|Discussion"
        },
        {
          contentStage: "ONE-TO-MANY RELATIONS",
          durationMinutes: 10,
          teacherActivity: 'Define one-to-many relation on the board: one element in the domain maps to more than one element in the range. Draw arrow diagrams for "2 \u2192 4, 6, 8, 10" (is a factor of).',
          learnersActivity: "Learners copy the definition and arrow diagrams into exercise books and identify domain and range.",
          method: "Explanation|Demonstration|Question & Answer"
        },
        {
          contentStage: "MANY-TO-ONE RELATIONS",
          durationMinutes: 8,
          teacherActivity: 'Draw "4 \u2192 2, 6 \u2192 2, 8 \u2192 2" (is a multiple of). Give local market example: "Many traders \u2192 one market gate." Ask pairs to share a home example.',
          learnersActivity: 'Learners copy the diagram, discuss in pairs, and share examples such as "many learners \u2192 one class teacher".',
          method: "Discussion|Think-Pair-Share|Guided Practice"
        },
        {
          contentStage: "CLASSIFYING AND ILLUSTRATING",
          durationMinutes: 6,
          teacherActivity: "Write three relations on the board and ask groups of four to label each as one-to-many or many-to-one and draw arrow diagrams.",
          learnersActivity: "Learners work in groups of four, draw arrow diagrams, present one on the board, and check their work.",
          method: "Group Work|Problem-Solving|Peer Learning"
        },
        {
          contentStage: "EXERCISE",
          durationMinutes: 8,
          teacherActivity: "Write 5 practice questions on the board for pupils to solve individually in their exercise books while circulating to mark.",
          learnersActivity: "Pupils complete the exercise individually as instructed, showing all working.",
          method: "Individual Work"
        },
        {
          contentStage: "CONCLUSION",
          durationMinutes: 4,
          teacherActivity: "Ask recap questions distinguishing one-to-many vs many-to-one, summarise arrow direction, and give homework instructions.",
          learnersActivity: "Learners participate in review, summarise key rules, and copy homework.",
          method: "Question & Answer|Discussion"
        }
      ],
      homeworkQuestions: [
        'Draw an arrow diagram for "3 \u2192 3, 6, 9, 12" and state its type.',
        "Give two many-to-one examples from your home or school and draw them.",
        'List the multiples of 5 up to 40 and show whether "5 \u2192 its multiples" is one-to-many or many-to-one.'
      ],
      homeworkInstructions: "Open your homework book. Write today\u2019s date and title. Answer all 3 questions neatly, showing your working. Bring it to the next lesson.",
      homeworkDue: "Next lesson"
    }
  },
  {
    id: "sample-scheme-g4-he",
    type: "scheme",
    title: "Home Economics \u2014 Term 3 Scheme of Work (Grade 4)",
    subject: "Home Economics",
    grade: "Grade 4",
    framework: "CBC",
    createdAt: "2026-01-14T10:00:00.000Z",
    updatedAt: "2026-01-14T10:00:00.000Z",
    content: {
      kind: "scheme",
      schoolName: "Kabulonga Girls Secondary School",
      province: "Lusaka",
      district: "Lusaka",
      teacherName: "Mutale Mwamba",
      tsNumber: "TS-2019-04821",
      subject: "Home Economics",
      grade: "Grade 4",
      framework: "CBC",
      term: "Term 3",
      year: "2026",
      rows: [
        {
          week: 1,
          isMilestoneRow: true,
          milestoneLabel: "REVISION",
          topic: "REVISION",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        },
        {
          week: 2,
          topic: "4.8 Sewing",
          subTopic: "4.8.1 Basic sewing skills",
          specificCompetences: "4.8.1.1 Develop the basic sewing skills",
          learningActivities: [
            "Using simple sewing tools",
            "Demonstrating basic sewing skills (threading needle, tying knots, basic stitches)",
            "Designing and making simple projects"
          ],
          expectedStandard: "Basic sewing skills developed accordingly",
          tlMethods: "Demonstration, Guided practice",
          tlMaterials: "Needles, thread, fabric scraps, scissors",
          references: "CBC Module"
        },
        {
          week: 3,
          topic: "4.8 Sewing",
          subTopic: "4.8.1 Basic sewing skills",
          specificCompetences: "4.8.1.1 Develop the basic sewing skills",
          learningActivities: [
            "Practising running, back, and hemming stitches",
            "Designing and stitching a simple pocket or handkerchief"
          ],
          expectedStandard: "Basic sewing skills developed accordingly",
          tlMethods: "Demonstration, Group work",
          tlMaterials: "Fabric samples, needles, thread",
          references: "CBC Module"
        },
        {
          week: 4,
          topic: "4.9 Crafts",
          subTopic: "4.9.1 Knitting",
          specificCompetences: "4.9.1.1 Knit articles",
          learningActivities: [
            "Demonstrating basic knitting stitches",
            "Using knitting needles and yarn to knit articles"
          ],
          expectedStandard: "Articles knitted skillfully",
          tlMethods: "Demonstration, Peer practice",
          tlMaterials: "Knitting needles, wool/yarn",
          references: "CBC Module"
        },
        {
          week: 5,
          isMilestoneRow: true,
          milestoneLabel: "END OF TERM TEST",
          topic: "END OF TERM TEST",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        },
        {
          week: 6,
          topic: "4.9 Crafts",
          subTopic: "4.9.2 Crocheting",
          specificCompetences: "4.9.2.1 Crochet articles",
          learningActivities: [
            "Demonstrating crocheting techniques",
            "Crocheting simple articles"
          ],
          expectedStandard: "Articles crocheted skillfully",
          tlMethods: "Demonstration, Guided practice",
          tlMaterials: "Crochet hooks, yarn",
          references: "CBC Module"
        },
        {
          week: 7,
          topic: "4.9 Crafts",
          subTopic: "4.9.2 Crocheting",
          specificCompetences: "4.9.2.1 Crochet articles",
          learningActivities: [
            "Completing crocheted table mats or doilies",
            "Evaluating neatness and tension"
          ],
          expectedStandard: "Articles crocheted skillfully",
          tlMethods: "Individual practice, Exhibition",
          tlMaterials: "Crochet hooks, cotton yarn",
          references: "CBC Module"
        },
        {
          week: 8,
          topic: "4.10 Consumer education",
          subTopic: "4.10.1 Consumer rights and protection",
          specificCompetences: "4.10.1.1 Practise consumer rights and protection",
          learningActivities: [
            "Discussing consumer rights and protection",
            "Analysing factors that influence buying behaviour",
            "Determining how packaging influences selling",
            "Role playing consumer rights"
          ],
          expectedStandard: "Consumer rights and protection practised accordingly",
          tlMethods: "Discussion, Role play",
          tlMaterials: "Sample food packaging, price tags",
          references: "CBC Module"
        },
        {
          week: 9,
          topic: "4.10 Consumer education",
          subTopic: "4.10.1 Consumer rights and protection",
          specificCompetences: "4.10.1.1 Practise consumer rights and protection",
          learningActivities: [
            "Checking expiry dates and quality labels on Zambian goods",
            "Role playing reporting faulty goods"
          ],
          expectedStandard: "Consumer rights and protection practised accordingly",
          tlMethods: "Group work, Case study",
          tlMaterials: "Empty grocery packages, ZABS label chart",
          references: "CBC Module"
        },
        {
          week: 10,
          isMilestoneRow: true,
          milestoneLabel: "REVISION",
          topic: "REVISION",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        },
        {
          week: 11,
          isMilestoneRow: true,
          milestoneLabel: "REVISION",
          topic: "REVISION",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        },
        {
          week: 12,
          isMilestoneRow: true,
          milestoneLabel: "REVISION",
          topic: "REVISION",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        },
        {
          week: 13,
          isMilestoneRow: true,
          milestoneLabel: "END OF TERM TEST",
          topic: "END OF TERM TEST",
          subTopic: "",
          specificCompetences: "",
          learningActivities: [],
          expectedStandard: "",
          tlMethods: "",
          tlMaterials: "",
          references: ""
        }
      ]
    }
  },
  {
    id: "sample-iwp-2026",
    type: "individual_work_plan",
    title: "Individual Work Plan \u2014 2026 Appraisal",
    subject: "All Study Areas",
    grade: "Grade 5",
    framework: "CBC",
    createdAt: "2026-01-08T08:00:00.000Z",
    updatedAt: "2026-01-08T08:00:00.000Z",
    content: {
      kind: "individual_work_plan",
      schoolName: "Kabulonga Girls Secondary School",
      jobHolderName: "Mutale Mwamba",
      workPlanPeriod: "1ST JANUARY 2026 TO 31ST DECEMBER 2026",
      jobTitle: "CLASS TEACHER",
      tsNumber: "TS-2019-04821",
      employeeNumber: "EMP-2019-1142",
      departmentSection: "Primary",
      jobPurpose: "To teach effectively in order to impart relevant knowledge, skills, values and attitudes to learners.",
      grade: "Grade 5",
      subject: "All Study Areas",
      rows: [
        {
          keyResultArea: "PLANNING",
          principalAccountabilities: [
            "To plan appropriate teaching and learning activities.",
            "To organize teaching and learning materials that will ensure smooth delivery of knowledge, skills, attitudes and values to learners."
          ],
          targetsPerformanceStandards: [
            "To prepare 18 schemes of work for my classes for the whole year 2026 (Grade 5).",
            "To prepare 234 Weekly Forecasts for my classes for the whole year 2026 (Grade 5).",
            "To prepare daily lesson plans for my classes for the whole year 2026 (Grade 5)."
          ],
          scheduleOfActivities: [
            "Schemes of work in all study areas once in a term.",
            "Weekly Forecasts every week for a term.",
            "Lesson plans daily in a term.",
            "Organize teaching and learning materials in advance."
          ],
          rating: ""
        },
        {
          keyResultArea: "TEACHING",
          principalAccountabilities: [
            "To teach effectively in order to ensure relevant knowledge, skills, values and attitudes are imparted in learners."
          ],
          targetsPerformanceStandards: [
            "To teach my class daily in all study areas and organize teaching and learning materials in advance.",
            "To deliver all weekly periods as allocated on the school timetable."
          ],
          scheduleOfActivities: [
            "To teach all study areas to all learners.",
            "To choose suitable methods of teaching and also organize suitable teaching and learning materials daily."
          ],
          rating: ""
        },
        {
          keyResultArea: "CLASS MANAGEMENT",
          principalAccountabilities: [
            "To supervise and control all class activities in order to provide a peaceful and conducive teaching and learning environment for all learners."
          ],
          targetsPerformanceStandards: [
            "To help learners choose their class representatives termly, mark the class attendance register daily and give relevant guidance every time."
          ],
          scheduleOfActivities: [
            "Help learners choose their class representatives.",
            "Mark class attendance register.",
            "Supervise and control all class activities."
          ],
          rating: ""
        },
        {
          keyResultArea: "ASSESSMENT",
          principalAccountabilities: [
            "To assess all learners\u2019 performance regularly and also to check teachers\u2019 strengths and weaknesses so that an alternative measure can be employed."
          ],
          targetsPerformanceStandards: [
            "To assess all learners daily, weekly, monthly and termly and also keep a record of work where need be.",
            "To administer and analyse 12 tests across the year 2026 \u2014 monthly and end of term for Grade 5."
          ],
          scheduleOfActivities: [
            "Assess all learners.",
            "To keep record of work.",
            "Analyse end of term results and act on the weaknesses identified."
          ],
          rating: ""
        }
      ],
      supervisorName: "",
      countersigningOfficerName: "Head Teacher"
    }
  }
];

// server/curriculumDb.ts
var DATA_DIR2 = path4.resolve(APP_ROOT, "data");
var DB_PATH = path4.join(DATA_DIR2, "curriculum-db.json");
var ADMIN_AUTH_PATH = path4.join(DATA_DIR2, "admin-auth.json");
var UPLOAD_DIR = path4.resolve(APP_ROOT, "uploads", "curriculum");
var SESSION_TTL_MS2 = 12 * 60 * 60 * 1e3;
var sessions = /* @__PURE__ */ new Map();
function ensureDirs() {
  fs3.mkdirSync(DATA_DIR2, { recursive: true });
  fs3.mkdirSync(UPLOAD_DIR, { recursive: true });
}
function atomicWriteJson(targetPath, data) {
  ensureDirs();
  const tmpPath = `${targetPath}.${crypto4.randomBytes(6).toString("hex")}.tmp`;
  fs3.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs3.renameSync(tmpPath, targetPath);
}
function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}
function normalizeTitle(value) {
  return value.toLowerCase().replace(/^\d+(?:\.\d+)*\s*[-–:.]?\s*/, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function normalizeCode(value) {
  return value.toLowerCase().replace(/[^a-z0-9.]/g, "").trim();
}
function compareTopicCode(a, b) {
  const pa = a.topicCode.split(".").map((n) => parseInt(n, 10));
  const pb = b.topicCode.split(".").map((n) => parseInt(n, 10));
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i++) {
    const va = Number.isFinite(pa[i]) ? pa[i] : Number.NaN;
    const vb = Number.isFinite(pb[i]) ? pb[i] : Number.NaN;
    if (Number.isFinite(va) && Number.isFinite(vb) && va !== vb) {
      return va - vb;
    }
    if (Number.isFinite(va) && !Number.isFinite(vb)) return -1;
    if (!Number.isFinite(va) && Number.isFinite(vb)) return 1;
  }
  return a.topic.localeCompare(b.topic);
}
function inferEducationLevel(grade) {
  const g = grade.toLowerCase();
  if (g.includes("ece") || g.includes("early childhood")) return "ECE";
  const match = ZAMBIAN_GRADES.find((z) => z.label.toLowerCase() === g);
  if (match) return match.level;
  if (g.includes("form 1") || g.includes("form 2") || g.includes("grade 8") || g.includes("grade 9")) {
    return "Junior Secondary";
  }
  if (g.includes("form 3") || g.includes("form 4") || g.includes("form 5") || g.includes("form 6") || g.includes("grade 10") || g.includes("grade 11") || g.includes("grade 12") || g.includes("a-level")) {
    return "Senior Secondary";
  }
  return "Primary";
}
function buildSeedDatabase() {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const seedDoc = {
    id: "seed-cdc-bank",
    originalFilename: "Zambia CDC Seed Syllabus Bank (Built-in)",
    storedFilename: "",
    mimeType: "application/json",
    sizeBytes: 0,
    extractionMethod: "seed",
    extractionStatus: "processed",
    extractionNotes: "Initial published curriculum units seeded from the application syllabus bank. Upload official MoE/CDC PDF, DOCX, or XLSX files to expand and review records.",
    extractedCount: ALL_AVAILABLE_SYLLABUS_UNITS.length,
    duplicateCount: 0,
    status: "published",
    uploadedAt: now,
    uploadedBy: "system"
  };
  const records = ALL_AVAILABLE_SYLLABUS_UNITS.map((unit, idx) => {
    const educationLevel = unit.grade.toLowerCase().includes("ece") ? "ECE" : unit.level;
    const subtopics = (unit.subTopics.length > 0 ? unit.subTopics : [unit.topic]).map((subTitle, sIdx) => {
      const codeMatch = subTitle.match(/^(\d+(?:\.\d+)+)\s+/);
      const subCode = codeMatch ? codeMatch[1] : `${unit.code || idx + 1}.${sIdx + 1}`;
      const matchedOutcomes = unit.subTopics.length <= 1 ? unit.specificOutcomes : unit.specificOutcomes.filter((_, oIdx) => oIdx % unit.subTopics.length === sIdx);
      const finalOutcomeStrings = matchedOutcomes.length > 0 ? matchedOutcomes : unit.specificOutcomes.slice(0, 1);
      const outcomes = finalOutcomeStrings.map((desc, oIdx) => {
        const oMatch = desc.match(/^(\d+(?:\.\d+)+)\s*[-–:.]?\s*/);
        return {
          id: `${unit.id}-s${sIdx + 1}-o${oIdx + 1}`,
          code: oMatch ? oMatch[1] : `${subCode}.${oIdx + 1}`,
          description: desc,
          contentAreas: [subTitle],
          skillsValues: [...unit.competences, ...unit.values],
          suggestedActivities: [
            `Guided classroom inquiry and practice on ${subTitle.toLowerCase()}`
          ],
          assessmentGuidelines: unit.crossCuttingIssues.length ? [`Oral questioning, class exercises, and observation linking ${unit.crossCuttingIssues.join(", ")}`] : ["Oral questioning, class exercises, and practical observation"]
        };
      });
      return {
        id: `${unit.id}-s${sIdx + 1}`,
        code: subCode,
        title: subTitle,
        outcomes
      };
    });
    return {
      id: unit.id || `seed-${idx + 1}`,
      framework: unit.framework,
      educationLevel,
      grade: unit.grade,
      subject: unit.subject,
      term: unit.term,
      topicCode: unit.code || String(idx + 1),
      topic: unit.topic,
      subtopics,
      competences: unit.competences,
      values: unit.values,
      crossCuttingIssues: unit.crossCuttingIssues,
      recommendedAids: unit.recommendedAids,
      sourceDocumentId: seedDoc.id,
      sourceReference: `CDC ${unit.framework} ${unit.grade} ${unit.subject} \u2014 Code ${unit.code}`,
      sourceProvenance: unit.id?.startsWith("cdc-gen-") ? "template_seed" : "curated_baseline",
      status: "published",
      createdAt: now,
      updatedAt: now
    };
  });
  return {
    version: 1,
    updatedAt: now,
    documents: [seedDoc],
    records
  };
}
var CurriculumDatabase = class {
  constructor() {
    ensureDirs();
    this.data = this.load();
  }
  load() {
    if (!fs3.existsSync(DB_PATH)) {
      const seeded2 = buildSeedDatabase();
      atomicWriteJson(DB_PATH, seeded2);
      return seeded2;
    }
    try {
      const raw = JSON.parse(fs3.readFileSync(DB_PATH, "utf-8"));
      if (raw && Array.isArray(raw.records) && Array.isArray(raw.documents)) {
        let migrated = false;
        const records = raw.records.map((r) => {
          if (r.sourceProvenance) return r;
          migrated = true;
          const inferred = r.sourceDocumentId === "seed-cdc-bank" ? r.id?.startsWith("cdc-gen-") ? "template_seed" : "curated_baseline" : "uploaded_official";
          return { ...r, sourceProvenance: inferred };
        });
        const next = { ...raw, records };
        if (migrated) {
          atomicWriteJson(DB_PATH, next);
        }
        return next;
      }
    } catch (err) {
      console.error("Failed to read curriculum DB, reseeding:", err);
    }
    const seeded = buildSeedDatabase();
    atomicWriteJson(DB_PATH, seeded);
    return seeded;
  }
  recordAudit(action, summary, opts) {
    if (!Array.isArray(this.data.history)) {
      this.data.history = [];
    }
    this.data.history.unshift({
      id: `aud-${crypto4.randomBytes(5).toString("hex")}`,
      action,
      summary,
      recordId: opts?.recordId,
      documentId: opts?.documentId,
      actor: opts?.actor ?? "admin",
      version: opts?.version,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
    if (this.data.history.length > 500) {
      this.data.history = this.data.history.slice(0, 500);
    }
  }
  save() {
    this.data.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    atomicWriteJson(DB_PATH, this.data);
  }
  publishedRecords() {
    return this.data.records.filter(
      (r) => r.status === "published" && r.isActive !== false
    );
  }
  // ==================== DUPLICATE DETECTION ====================
  findDuplicate(candidate) {
    const cCode = normalizeCode(candidate.topicCode);
    const cTitle = normalizeTitle(candidate.topic);
    const cGrade = candidate.grade.trim().toLowerCase();
    const cSubject = candidate.subject.trim().toLowerCase();
    for (const existing of this.data.records) {
      if (candidate.excludeId && existing.id === candidate.excludeId) continue;
      if (existing.framework !== candidate.framework) continue;
      if (existing.grade.trim().toLowerCase() !== cGrade) continue;
      if (existing.subject.trim().toLowerCase() !== cSubject) continue;
      const eCode = normalizeCode(existing.topicCode);
      const eTitle = normalizeTitle(existing.topic);
      if (cCode && eCode && cCode === eCode && !cCode.startsWith("cdc-")) {
        return {
          recordId: existing.id,
          reason: `Matches existing topic code "${existing.topicCode}" (${existing.status})`
        };
      }
      if (cTitle && eTitle && cTitle === eTitle) {
        return {
          recordId: existing.id,
          reason: `Matches existing topic title "${existing.topic}" (${existing.status})`
        };
      }
    }
    return null;
  }
  // ==================== PUBLIC HIERARCHICAL QUERIES ====================
  getFrameworks() {
    const pub = this.publishedRecords();
    const cbcCount = pub.filter((r) => r.framework === "CBC").length;
    const obcCount = pub.filter((r) => r.framework === "OBC").length;
    return [
      { id: "CBC", label: "New \xB7 Competence-Based Curriculum (CBC)", count: cbcCount },
      { id: "OBC", label: "Old \xB7 Outcome-Based Curriculum (OBC)", count: obcCount }
    ];
  }
  getGrades(framework) {
    const pub = this.publishedRecords().filter(
      (r) => framework ? r.framework === framework : true
    );
    const counts = /* @__PURE__ */ new Map();
    for (const r of pub) {
      counts.set(r.grade, (counts.get(r.grade) ?? 0) + 1);
    }
    const ordered = ZAMBIAN_GRADES.map((g) => ({
      label: g.label,
      level: g.label.toLowerCase().includes("ece") ? "ECE" : g.level,
      topicCount: counts.get(g.label) ?? 0
    }));
    const seen = new Set(ordered.map((o) => o.label));
    for (const [label, count] of counts.entries()) {
      if (!seen.has(label)) {
        ordered.push({
          label,
          level: inferEducationLevel(label),
          topicCount: count
        });
      }
    }
    return ordered;
  }
  getSubjects(framework, grade) {
    const pub = this.publishedRecords().filter(
      (r) => framework ? r.framework === framework : true
    );
    const targetLevel = grade ? inferEducationLevel(grade) : null;
    const levelKey = targetLevel === "ECE" ? "Primary" : targetLevel === "Primary" || targetLevel === "Junior Secondary" || targetLevel === "Senior Secondary" ? targetLevel : null;
    const exactCounts = /* @__PURE__ */ new Map();
    const levelCounts = /* @__PURE__ */ new Map();
    for (const r of pub) {
      if (grade && r.grade === grade) {
        exactCounts.set(r.subject, (exactCounts.get(r.subject) ?? 0) + 1);
      }
      if (!targetLevel || r.educationLevel === targetLevel) {
        levelCounts.set(r.subject, (levelCounts.get(r.subject) ?? 0) + 1);
      }
    }
    const baseSubjects = levelKey ? SUBJECTS_BY_LEVEL[levelKey] : Array.from(
      /* @__PURE__ */ new Set([
        ...SUBJECTS_BY_LEVEL.Primary,
        ...SUBJECTS_BY_LEVEL["Junior Secondary"],
        ...SUBJECTS_BY_LEVEL["Senior Secondary"]
      ])
    );
    const subjectSet = new Set(baseSubjects);
    for (const r of pub) {
      if (!grade || r.grade === grade || r.educationLevel === targetLevel) {
        subjectSet.add(r.subject);
      }
    }
    return Array.from(subjectSet).map((name) => ({
      name,
      exactGradeCount: exactCounts.get(name) ?? 0,
      topicCount: exactCounts.get(name) || levelCounts.get(name) || 0
    }));
  }
  getTopics(params) {
    const q = (params.q ?? "").trim().toLowerCase();
    const targetLevel = inferEducationLevel(params.grade);
    const pub = this.publishedRecords();
    const matchesQuery = (r) => {
      if (!q) return true;
      return r.topic.toLowerCase().includes(q) || r.topicCode.toLowerCase().includes(q) || r.subtopics.some(
        (s) => s.title.toLowerCase().includes(q) || s.outcomes.some((o) => o.description.toLowerCase().includes(q))
      );
    };
    const bySubject = pub.filter(
      (r) => (!params.framework || r.framework === params.framework) && r.subject.toLowerCase() === params.subject.toLowerCase() && matchesQuery(r)
    );
    const exact = bySubject.filter((r) => r.grade === params.grade).sort(compareTopicCode).map((r) => ({ ...r, matchScope: "exact_grade" }));
    const seenKeys = new Set(exact.map((r) => normalizeTitle(r.topic)));
    const levelShared = params.includeFallbackLevel !== false ? bySubject.filter(
      (r) => r.grade !== params.grade && r.educationLevel === targetLevel && !seenKeys.has(normalizeTitle(r.topic))
    ).sort(compareTopicCode).map((r) => {
      seenKeys.add(normalizeTitle(r.topic));
      return { ...r, matchScope: "level_shared" };
    }) : [];
    return [...exact, ...levelShared];
  }
  getSubtopics(params) {
    const idSet = new Set(params.topicIds);
    const q = (params.q ?? "").trim().toLowerCase();
    const out = [];
    for (const rec of this.publishedRecords()) {
      if (!idSet.has(rec.id)) continue;
      if (params.framework && rec.framework !== params.framework) continue;
      for (const sub of rec.subtopics) {
        if (q && !sub.title.toLowerCase().includes(q) && !sub.code.toLowerCase().includes(q) && !sub.outcomes.some((o) => o.description.toLowerCase().includes(q))) {
          continue;
        }
        out.push({
          ...sub,
          topicId: rec.id,
          topicTitle: rec.topic,
          topicCode: rec.topicCode
        });
      }
    }
    return out;
  }
  getOutcomes(params) {
    const topicSet = params.topicIds?.length ? new Set(params.topicIds) : null;
    const subSet = params.subtopicIds?.length ? new Set(params.subtopicIds) : null;
    const q = (params.q ?? "").trim().toLowerCase();
    const results = [];
    for (const rec of this.publishedRecords()) {
      if (params.framework && rec.framework !== params.framework) continue;
      if (topicSet && !topicSet.has(rec.id)) continue;
      for (const sub of rec.subtopics) {
        if (subSet && !subSet.has(sub.id)) continue;
        for (const outcome of sub.outcomes) {
          if (q && !outcome.description.toLowerCase().includes(q) && !outcome.code.toLowerCase().includes(q) && !outcome.contentAreas.some((c) => c.toLowerCase().includes(q))) {
            continue;
          }
          results.push({
            ...outcome,
            topicId: rec.id,
            topicTitle: rec.topic,
            subtopicId: sub.id,
            subtopicTitle: sub.title,
            sourceReference: rec.sourceReference
          });
        }
      }
    }
    return results;
  }
  getCurriculumContext(params) {
    const topicSet = params.topicIds?.length ? new Set(params.topicIds) : null;
    const subSet = params.subtopicIds?.length ? new Set(params.subtopicIds) : null;
    const outSet = params.outcomeIds?.length ? new Set(params.outcomeIds) : null;
    const matchingRecords = topicSet ? this.publishedRecords().filter(
      (r) => topicSet.has(r.id) && r.framework === params.framework
    ) : this.getTopics({
      framework: params.framework,
      grade: params.grade,
      subject: params.subject
    });
    const topics = matchingRecords.map((rec) => ({
      id: rec.id,
      code: rec.topicCode,
      topic: rec.topic,
      sourceReference: rec.sourceReference,
      competences: rec.competences,
      values: rec.values,
      crossCuttingIssues: rec.crossCuttingIssues,
      recommendedAids: rec.recommendedAids,
      subtopics: rec.subtopics.filter((s) => !subSet || subSet.has(s.id)).map((s) => ({
        id: s.id,
        code: s.code,
        title: s.title,
        outcomes: s.outcomes.filter((o) => !outSet || outSet.has(o.id)).map((o) => ({
          id: o.id,
          code: o.code,
          description: o.description,
          contentAreas: o.contentAreas,
          skillsValues: o.skillsValues,
          suggestedActivities: o.suggestedActivities,
          assessmentGuidelines: o.assessmentGuidelines
        }))
      }))
    }));
    return {
      framework: params.framework,
      grade: params.grade,
      subject: params.subject,
      topics
    };
  }
  getStats() {
    const byFramework = {};
    const byLevel = {};
    const byProvenance = {};
    const grades = /* @__PURE__ */ new Set();
    const subjects = /* @__PURE__ */ new Set();
    let publishedRecords = 0;
    let draftRecords = 0;
    let approvedRecords = 0;
    let duplicateFlags = 0;
    for (const r of this.data.records) {
      const prov = r.sourceProvenance || "uploaded_official";
      byProvenance[prov] = (byProvenance[prov] ?? 0) + 1;
      if (r.status === "published") {
        publishedRecords++;
        byFramework[r.framework] = (byFramework[r.framework] ?? 0) + 1;
        byLevel[r.educationLevel] = (byLevel[r.educationLevel] ?? 0) + 1;
        grades.add(r.grade);
        subjects.add(r.subject);
      } else if (r.status === "draft") {
        draftRecords++;
      } else if (r.status === "approved") {
        approvedRecords++;
      }
      if (r.duplicateOfId) {
        duplicateFlags++;
      }
    }
    return {
      totalRecords: this.data.records.length,
      publishedRecords,
      draftRecords,
      approvedRecords,
      duplicateFlags,
      totalDocuments: this.data.documents.length,
      byFramework,
      byLevel,
      byProvenance,
      totalGrades: grades.size,
      totalSubjects: subjects.size
    };
  }
  // ==================== ADMIN OPERATIONS ====================
  listDocuments() {
    return [...this.data.documents].sort(
      (a, b) => b.uploadedAt.localeCompare(a.uploadedAt)
    );
  }
  addDocument(doc) {
    this.data.documents.unshift(doc);
    this.save();
    return doc;
  }
  updateDocument(id, patch) {
    const idx = this.data.documents.findIndex((d) => d.id === id);
    if (idx < 0) return null;
    this.data.documents[idx] = { ...this.data.documents[idx], ...patch };
    this.save();
    return this.data.documents[idx];
  }
  listRecords(filter) {
    const q = (filter?.q ?? "").trim().toLowerCase();
    return this.data.records.filter((r) => {
      if (filter?.status && filter.status !== "all" && r.status !== filter.status) {
        return false;
      }
      if (filter?.framework && r.framework !== filter.framework) return false;
      if (filter?.grade && r.grade !== filter.grade) return false;
      if (filter?.subject && r.subject.toLowerCase() !== filter.subject.toLowerCase()) {
        return false;
      }
      if (filter?.sourceDocumentId && r.sourceDocumentId !== filter.sourceDocumentId) {
        return false;
      }
      if (q) {
        const hit = r.topic.toLowerCase().includes(q) || r.topicCode.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q) || r.grade.toLowerCase().includes(q) || r.sourceReference.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  addDraftRecords(items, sourceDocumentId) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const created = [];
    let duplicateCount = 0;
    for (const item of items) {
      const id = `cur-${slug(item.subject)}-${crypto4.randomBytes(4).toString("hex")}`;
      const dup = this.findDuplicate({
        framework: item.framework,
        grade: item.grade,
        subject: item.subject,
        topicCode: item.topicCode,
        topic: item.topic
      });
      if (dup) duplicateCount++;
      const subtopics = (item.subtopics.length > 0 ? item.subtopics : [
        {
          code: item.topicCode ? `${item.topicCode}.1` : "1.1",
          title: item.topic,
          outcomes: []
        }
      ]).map((sub, sIdx) => ({
        id: `${id}-s${sIdx + 1}`,
        code: sub.code || `${item.topicCode || "1"}.${sIdx + 1}`,
        title: sub.title,
        outcomes: (sub.outcomes ?? []).map((o, oIdx) => ({
          id: `${id}-s${sIdx + 1}-o${oIdx + 1}`,
          code: o.code || `${sub.code || sIdx + 1}.${oIdx + 1}`,
          description: o.description,
          contentAreas: o.contentAreas ?? [],
          skillsValues: o.skillsValues ?? [],
          suggestedActivities: o.suggestedActivities ?? [],
          assessmentGuidelines: o.assessmentGuidelines ?? []
        }))
      }));
      const rec = {
        id,
        framework: item.framework,
        educationLevel: item.educationLevel ?? inferEducationLevel(item.grade),
        grade: item.grade,
        subject: item.subject,
        term: item.term,
        topicCode: item.topicCode || "",
        topic: item.topic,
        subtopics,
        competences: item.competences ?? [],
        values: item.values ?? [],
        crossCuttingIssues: item.crossCuttingIssues ?? [],
        recommendedAids: item.recommendedAids ?? [],
        sourceDocumentId,
        sourceReference: item.sourceReference,
        sourceProvenance: "uploaded_official",
        status: "draft",
        duplicateOfId: dup?.recordId,
        duplicateReason: dup?.reason,
        createdAt: now,
        updatedAt: now
      };
      this.data.records.unshift(rec);
      created.push(rec);
    }
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "upload_extract",
      `Added ${created.length} draft record(s) from source document (${duplicateCount} potential duplicate(s) flagged).`,
      { documentId: sourceDocumentId }
    );
    this.save();
    return { records: created, duplicateCount };
  }
  updateRecord(id, patch) {
    const idx = this.data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const current = this.data.records[idx];
    const nextVersion = (current.version ?? 1) + 1;
    const next = {
      ...current,
      ...patch,
      id: current.id,
      version: nextVersion,
      educationLevel: patch.grade ? inferEducationLevel(patch.grade) : patch.educationLevel ?? current.educationLevel,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    const dup = this.findDuplicate({
      framework: next.framework,
      grade: next.grade,
      subject: next.subject,
      topicCode: next.topicCode,
      topic: next.topic,
      excludeId: next.id
    });
    next.duplicateOfId = dup?.recordId;
    next.duplicateReason = dup?.reason;
    this.data.records[idx] = next;
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "edit",
      `Updated "${next.topic}" (${next.framework} ${next.grade} ${next.subject}) to v${nextVersion}.`,
      { recordId: next.id, version: nextVersion }
    );
    this.save();
    return next;
  }
  toggleRecordActive(id, isActive) {
    const idx = this.data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const current = this.data.records[idx];
    const nextVersion = (current.version ?? 1) + 1;
    const updated = {
      ...current,
      isActive,
      version: nextVersion,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.data.records[idx] = updated;
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      isActive ? "activate" : "deactivate",
      `${isActive ? "Activated" : "Deactivated"} "${updated.topic}" (${updated.grade} ${updated.subject}).`,
      { recordId: updated.id, version: nextVersion }
    );
    this.save();
    return updated;
  }
  addSubtopic(recordId, payload) {
    const idx = this.data.records.findIndex((r) => r.id === recordId);
    if (idx < 0) return null;
    const current = this.data.records[idx];
    const sIdx = current.subtopics.length + 1;
    const subId = `${current.id}-s${sIdx}-${crypto4.randomBytes(2).toString("hex")}`;
    const subCode = payload.code?.trim() || `${current.topicCode || "1"}.${sIdx}`;
    const outcomes = payload.outcomeDescription?.trim() ? [
      {
        id: `${subId}-o1`,
        code: `${subCode}.1`,
        description: payload.outcomeDescription.trim(),
        contentAreas: payload.contentAreas ?? [],
        skillsValues: payload.skillsValues ?? [],
        suggestedActivities: payload.suggestedActivities ?? [],
        assessmentGuidelines: payload.assessmentGuidelines ?? []
      }
    ] : [];
    const nextVersion = (current.version ?? 1) + 1;
    const updated = {
      ...current,
      subtopics: [
        ...current.subtopics,
        {
          id: subId,
          code: subCode,
          title: payload.title.trim(),
          outcomes
        }
      ],
      version: nextVersion,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.data.records[idx] = updated;
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "add_subtopic",
      `Added subtopic "${payload.title.trim()}" to "${updated.topic}" (v${nextVersion}).`,
      { recordId: updated.id, version: nextVersion }
    );
    this.save();
    return updated;
  }
  approveRecord(id) {
    const idx = this.data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const current = this.data.records[idx];
    const nextVersion = (current.version ?? 1) + 1;
    this.data.records[idx] = {
      ...current,
      status: "published",
      isActive: true,
      version: nextVersion,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "publish",
      `Approved & published "${current.topic}" (${current.framework} ${current.grade} ${current.subject}) v${nextVersion}.`,
      { recordId: current.id, version: nextVersion }
    );
    this.save();
    return this.data.records[idx];
  }
  bulkPublishDocument(sourceDocumentId, includeDuplicates = false) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let publishedCount = 0;
    let skippedDuplicates = 0;
    for (let i = 0; i < this.data.records.length; i++) {
      const rec = this.data.records[i];
      if (rec.sourceDocumentId !== sourceDocumentId) continue;
      if (rec.status === "published") continue;
      if (rec.duplicateOfId && !includeDuplicates) {
        skippedDuplicates++;
        continue;
      }
      this.data.records[i] = {
        ...rec,
        status: "published",
        isActive: true,
        version: (rec.version ?? 1) + 1,
        updatedAt: now
      };
      publishedCount++;
    }
    const docIdx = this.data.documents.findIndex((d) => d.id === sourceDocumentId);
    if (docIdx >= 0) {
      this.data.documents[docIdx] = {
        ...this.data.documents[docIdx],
        status: skippedDuplicates > 0 ? "approved" : "published"
      };
    }
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "publish",
      `Bulk-published ${publishedCount} record(s) from document (${skippedDuplicates} duplicate(s) skipped).`,
      { documentId: sourceDocumentId }
    );
    this.save();
    return { publishedCount, skippedDuplicates };
  }
  deleteRecord(id) {
    const target = this.data.records.find((r) => r.id === id);
    if (!target) return false;
    this.data.records = this.data.records.filter((r) => r.id !== id);
    this.data.version = (this.data.version || 1) + 1;
    this.recordAudit(
      "delete",
      `Deleted "${target.topic}" (${target.framework} ${target.grade} ${target.subject}).`,
      { recordId: id }
    );
    this.save();
    return true;
  }
  getHistory(limit = 100) {
    return (this.data.history ?? []).slice(0, limit);
  }
  getCompletenessReport() {
    const groups = /* @__PURE__ */ new Map();
    for (const r of this.data.records) {
      const key = `${r.framework}::${r.grade}::${r.subject}`;
      let row = groups.get(key);
      if (!row) {
        row = {
          framework: r.framework,
          educationLevel: r.educationLevel,
          grade: r.grade,
          subject: r.subject,
          totalTopics: 0,
          activeTopics: 0,
          inactiveTopics: 0,
          draftTopics: 0,
          totalSubtopics: 0,
          totalOutcomes: 0,
          topicsMissingOutcomes: 0,
          completenessPct: 0
        };
        groups.set(key, row);
      }
      row.totalTopics++;
      if (r.status === "draft") {
        row.draftTopics++;
      } else if (r.isActive === false) {
        row.inactiveTopics++;
      } else {
        row.activeTopics++;
      }
      row.totalSubtopics += r.subtopics.length;
      const outCount = r.subtopics.reduce((acc, s) => acc + s.outcomes.length, 0);
      row.totalOutcomes += outCount;
      if (outCount === 0) {
        row.topicsMissingOutcomes++;
      }
    }
    const rows = Array.from(groups.values()).map((row) => {
      const withOutcomes = row.totalTopics - row.topicsMissingOutcomes;
      const outcomeScore = row.totalTopics > 0 ? withOutcomes / row.totalTopics : 0;
      const activeScore = row.totalTopics > 0 ? row.activeTopics / row.totalTopics : 0;
      row.completenessPct = Math.round((outcomeScore * 0.65 + activeScore * 0.35) * 100);
      return row;
    });
    return rows.sort((a, b) => {
      if (a.framework !== b.framework) return a.framework.localeCompare(b.framework);
      if (a.grade !== b.grade) return a.grade.localeCompare(b.grade);
      return a.subject.localeCompare(b.subject);
    });
  }
  getVersionSummary() {
    const activePublished = this.data.records.filter(
      (r) => r.status === "published" && r.isActive !== false
    ).length;
    const inactiveRecords = this.data.records.filter((r) => r.isActive === false).length;
    return {
      dbVersion: this.data.version || 1,
      updatedAt: this.data.updatedAt,
      totalRecords: this.data.records.length,
      activePublished,
      inactiveRecords,
      documentsCount: this.data.documents.length,
      recentUpdates: this.getHistory(25)
    };
  }
};
var curriculumDb = new CurriculumDatabase();
function hashPasscode(passcode, salt) {
  const s = salt ?? crypto4.randomBytes(16).toString("hex");
  const derived = crypto4.scryptSync(passcode, s, 32).toString("hex");
  return `${s}:${derived}`;
}
function verifyHash(passcode, stored) {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derivedHex = crypto4.scryptSync(passcode, salt, 32).toString("hex");
  const a = Buffer.from(derivedHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length) return false;
  return crypto4.timingSafeEqual(a, b);
}
function timingSafeTextEqual(a, b) {
  const ha = crypto4.createHash("sha256").update(a).digest();
  const hb = crypto4.createHash("sha256").update(b).digest();
  return crypto4.timingSafeEqual(ha, hb);
}
function getAdminAuthStatus() {
  if (process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0) {
    return { configured: true, mode: "env" };
  }
  if (fs3.existsSync(ADMIN_AUTH_PATH)) {
    return { configured: true, mode: "claimed" };
  }
  return { configured: false, mode: "unclaimed" };
}
function claimAdminPasscode(passcode) {
  const status = getAdminAuthStatus();
  if (status.configured) {
    throw new Error("Administrator access is already configured. Please sign in.");
  }
  if (passcode.trim().length < 6) {
    throw new Error("Administrator passcode must be at least 6 characters.");
  }
  const record = {
    passcodeHash: hashPasscode(passcode.trim()),
    claimedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  atomicWriteJson(ADMIN_AUTH_PATH, record);
  return issueAdminSession("Curriculum Administrator");
}
function verifyAdminLogin(passcode) {
  const clean = passcode.trim();
  if (!clean) return null;
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    if (timingSafeTextEqual(clean, envPass)) {
      return issueAdminSession("Curriculum Administrator");
    }
    return null;
  }
  if (!fs3.existsSync(ADMIN_AUTH_PATH)) {
    return null;
  }
  try {
    const stored = JSON.parse(fs3.readFileSync(ADMIN_AUTH_PATH, "utf-8"));
    if (stored.passcodeHash && verifyHash(clean, stored.passcodeHash)) {
      return issueAdminSession("Curriculum Administrator");
    }
  } catch {
    return null;
  }
  return null;
}
function issueAdminSession(label) {
  const token = crypto4.randomBytes(32).toString("hex");
  sessions.set(token, {
    token,
    label,
    expiresAt: Date.now() + SESSION_TTL_MS2
  });
  return { token };
}
function validateAdminToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return session;
}
function revokeAdminToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return;
  const token = authHeader.slice(7).trim();
  sessions.delete(token);
}

// server/documentExtractor.ts
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { extractText as extractPdfText } from "unpdf";
var ALL_SUBJECTS = Array.from(
  /* @__PURE__ */ new Set([
    ...SUBJECTS_BY_LEVEL.Primary,
    ...SUBJECTS_BY_LEVEL["Junior Secondary"],
    ...SUBJECTS_BY_LEVEL["Senior Secondary"]
  ])
);
function detectGrade(text, hint) {
  if (hint && hint.trim()) return hint.trim();
  const low = text.toLowerCase();
  if (low.includes("ece") || low.includes("early childhood")) return "ECE (3\u20135 Years)";
  const formMatch = low.match(/\bform\s*([1-6])\b/);
  if (formMatch) {
    const found = ZAMBIAN_GRADES.find(
      (g) => g.label.toLowerCase().startsWith(`form ${formMatch[1]}`)
    );
    if (found) return found.label;
  }
  const gradeMatch = low.match(/\bgrade\s*(\d{1,2})\b/);
  if (gradeMatch) {
    const num = Number(gradeMatch[1]);
    const found = ZAMBIAN_GRADES.find((g) => {
      const m = g.label.toLowerCase().match(/grade\s*(\d{1,2})/);
      return m && Number(m[1]) === num;
    });
    if (found) return found.label;
  }
  return "Grade 5";
}
function detectSubject(text, hint) {
  if (hint && hint.trim()) return hint.trim();
  const low = text.toLowerCase();
  const sorted = [...ALL_SUBJECTS].sort((a, b) => b.length - a.length);
  for (const subj of sorted) {
    if (low.includes(subj.toLowerCase())) return subj;
  }
  if (low.includes("math")) return "Mathematics";
  if (low.includes("english")) return "English Language";
  if (low.includes("science")) return "Integrated Science";
  if (low.includes("social")) return "Social Studies";
  if (low.includes("civic")) return "Civic Education";
  if (low.includes("home eco")) return "Home Economics";
  if (low.includes("ict") || low.includes("computer")) return "Computer Studies";
  return "General Syllabus";
}
function detectFramework(text, hint) {
  if (hint === "CBC" || hint === "OBC") return hint;
  const low = text.toLowerCase();
  if (low.includes("outcome-based") || low.includes("outcome based") || /\bobc\b/.test(low)) {
    return "OBC";
  }
  return "CBC";
}
function parseSpreadsheetBuffer(buffer, filename, hints) {
  const wb = XLSX.read(buffer, {
    type: "buffer",
    cellFormula: false,
    cellHTML: false,
    cellStyles: false
  });
  const textParts = [];
  const grouped = /* @__PURE__ */ new Map();
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
    if (rows.length === 0) continue;
    textParts.push(`SHEET: ${sheetName}`);
    const headers = Object.keys(rows[0] ?? {});
    textParts.push(headers.join(" | "));
    const findCol = (patterns) => headers.find((h) => {
      const hl = h.toLowerCase();
      return patterns.some((p) => hl.includes(p));
    });
    const topicCol = findCol(["topic"]);
    const subCol = findCol(["sub-topic", "subtopic", "sub topic"]);
    const codeCol = findCol(["code", "ref", "number", "unit"]);
    const outcomeCol = findCol(["outcome", "competenc", "objective"]);
    const contentCol = findCol(["content", "knowledge"]);
    const skillsCol = findCol(["skill", "value"]);
    const actCol = findCol(["activit"]);
    const assessCol = findCol(["assessment", "standard"]);
    const gradeCol = findCol(["grade", "class", "level", "form"]);
    const subjCol = findCol(["subject"]);
    const fwCol = findCol(["framework", "curriculum"]);
    const matCol = findCol(["material", "aid", "resource"]);
    for (const row of rows.slice(0, 400)) {
      const lineValues = headers.map((h) => String(row[h] ?? "").trim());
      if (lineValues.every((v) => !v)) continue;
      textParts.push(lineValues.join(" | "));
      if (!topicCol) continue;
      const rawTopic = String(row[topicCol] ?? "").trim();
      if (!rawTopic) continue;
      const rowGrade = gradeCol && row[gradeCol] ? detectGrade(String(row[gradeCol]), hints.grade) : detectGrade(`${filename} ${sheetName}`, hints.grade);
      const rowSubject = subjCol && row[subjCol] ? detectSubject(String(row[subjCol]), hints.subject) : detectSubject(`${filename} ${sheetName}`, hints.subject);
      const rowFw = fwCol && row[fwCol] ? detectFramework(String(row[fwCol]), hints.framework) : detectFramework(`${filename} ${sheetName}`, hints.framework);
      const codeFromCell = codeCol ? String(row[codeCol] ?? "").trim() : "";
      const codeMatch = rawTopic.match(/^(\d+(?:\.\d+)*)\s*[-–:.]?\s*/);
      const topicCode = codeFromCell || (codeMatch ? codeMatch[1] : "");
      const key = `${rowFw}::${rowGrade}::${rowSubject}::${topicCode || rawTopic.toLowerCase()}`;
      let draft = grouped.get(key);
      if (!draft) {
        draft = {
          framework: rowFw,
          grade: rowGrade,
          subject: rowSubject,
          topicCode,
          topic: rawTopic,
          subtopics: [],
          competences: [],
          values: [],
          crossCuttingIssues: [],
          recommendedAids: [],
          sourceReference: `${filename} (${sheetName}${topicCode ? `, Code ${topicCode}` : ""})`
        };
        grouped.set(key, draft);
      }
      const subTitle = subCol ? String(row[subCol] ?? "").trim() : rawTopic;
      const outcomeDesc = outcomeCol ? String(row[outcomeCol] ?? "").trim() : "";
      const content = contentCol ? String(row[contentCol] ?? "").trim() : "";
      const skills = skillsCol ? String(row[skillsCol] ?? "").trim() : "";
      const acts = actCol ? String(row[actCol] ?? "").trim() : "";
      const assess = assessCol ? String(row[assessCol] ?? "").trim() : "";
      const mats = matCol ? String(row[matCol] ?? "").trim() : "";
      if (mats && !draft.recommendedAids?.includes(mats)) {
        draft.recommendedAids = [...draft.recommendedAids ?? [], mats];
      }
      if (skills && !draft.competences?.includes(skills)) {
        draft.competences = [...draft.competences ?? [], skills];
      }
      let sub = draft.subtopics.find(
        (s) => s.title.toLowerCase() === (subTitle || rawTopic).toLowerCase()
      );
      if (!sub) {
        sub = {
          code: topicCode ? `${topicCode}.${draft.subtopics.length + 1}` : "",
          title: subTitle || rawTopic,
          outcomes: []
        };
        draft.subtopics.push(sub);
      }
      if (outcomeDesc) {
        sub.outcomes.push({
          code: sub.code ? `${sub.code}.${sub.outcomes.length + 1}` : "",
          description: outcomeDesc,
          contentAreas: content ? [content] : [],
          skillsValues: skills ? [skills] : [],
          suggestedActivities: acts ? [acts] : [],
          assessmentGuidelines: assess ? [assess] : []
        });
      }
    }
  }
  return {
    text: textParts.join("\n").slice(0, 6e4),
    structured: Array.from(grouped.values())
  };
}
function parsePlainTextDeterministic(text, filename, hints) {
  const framework = detectFramework(`${filename}
${text.slice(0, 2e3)}`, hints.framework);
  const grade = detectGrade(`${filename}
${text.slice(0, 2e3)}`, hints.grade);
  const subject = detectSubject(`${filename}
${text.slice(0, 2e3)}`, hints.subject);
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.length >= 4 && l.length <= 260);
  const drafts = [];
  let currentTopic = null;
  let currentSub = null;
  for (const line of lines) {
    const topicMatch = line.match(/^(\d+\.\d+)\s+[-–:]?\s*([A-Z][^\d].{3,100})$/);
    if (topicMatch && !/^\d+\.\d+\.\d+/.test(line)) {
      if (currentTopic) drafts.push(currentTopic);
      currentTopic = {
        framework,
        grade,
        subject,
        topicCode: topicMatch[1],
        topic: `${topicMatch[1]} ${topicMatch[2].trim()}`,
        subtopics: [],
        competences: [],
        values: [],
        crossCuttingIssues: [],
        recommendedAids: [],
        sourceReference: `${filename} \u2014 Code ${topicMatch[1]}`
      };
      currentSub = null;
      continue;
    }
    const subMatch = line.match(/^(\d+\.\d+\.\d+)\s+[-–:]?\s*(.{4,140})$/);
    if (subMatch && currentTopic) {
      currentSub = {
        code: subMatch[1],
        title: `${subMatch[1]} ${subMatch[2].trim()}`,
        outcomes: []
      };
      currentTopic.subtopics.push(currentSub);
      continue;
    }
    const outMatch = line.match(/^(\d+\.\d+\.\d+\.\d+)\s+[-–:]?\s*(.{6,240})$/);
    if (outMatch && currentTopic) {
      if (!currentSub) {
        currentSub = {
          code: currentTopic.topicCode ? `${currentTopic.topicCode}.1` : "",
          title: currentTopic.topic,
          outcomes: []
        };
        currentTopic.subtopics.push(currentSub);
      }
      currentSub.outcomes.push({
        code: outMatch[1],
        description: `${outMatch[1]} ${outMatch[2].trim()}`,
        contentAreas: [],
        skillsValues: [],
        suggestedActivities: [],
        assessmentGuidelines: []
      });
    }
  }
  if (currentTopic) drafts.push(currentTopic);
  return drafts.slice(0, 40);
}
var EXTRACTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    records: {
      type: "array",
      items: {
        type: "object",
        properties: {
          framework: { type: "string", description: 'Must be "CBC" or "OBC"' },
          grade: { type: "string" },
          subject: { type: "string" },
          topicCode: { type: "string" },
          topic: { type: "string" },
          competences: { type: "array", items: { type: "string" } },
          values: { type: "array", items: { type: "string" } },
          crossCuttingIssues: { type: "array", items: { type: "string" } },
          recommendedAids: { type: "array", items: { type: "string" } },
          subtopics: {
            type: "array",
            items: {
              type: "object",
              properties: {
                code: { type: "string" },
                title: { type: "string" },
                outcomes: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      code: { type: "string" },
                      description: { type: "string" },
                      contentAreas: { type: "array", items: { type: "string" } },
                      skillsValues: { type: "array", items: { type: "string" } },
                      suggestedActivities: { type: "array", items: { type: "string" } },
                      assessmentGuidelines: { type: "array", items: { type: "string" } }
                    },
                    required: [
                      "code",
                      "description",
                      "contentAreas",
                      "skillsValues",
                      "suggestedActivities",
                      "assessmentGuidelines"
                    ]
                  }
                }
              },
              required: ["code", "title", "outcomes"]
            }
          }
        },
        required: [
          "framework",
          "grade",
          "subject",
          "topicCode",
          "topic",
          "competences",
          "values",
          "crossCuttingIssues",
          "recommendedAids",
          "subtopics"
        ]
      }
    }
  },
  required: ["records"]
};
async function extractCurriculumFromUpload(params) {
  const {
    buffer,
    originalFilename,
    frameworkHint,
    gradeHint,
    subjectHint,
    ai,
    modelName,
    withRetry: withRetry2
  } = params;
  const ext = originalFilename.toLowerCase().split(".").pop() || "";
  const hints = { framework: frameworkHint, grade: gradeHint, subject: subjectHint };
  let extractedText = "";
  let xlsxStructured = [];
  try {
    if (ext === "docx") {
      const result = await mammoth.extractRawText({ buffer });
      extractedText = (result.value || "").trim();
    } else if (ext === "xlsx") {
      const parsed = parseSpreadsheetBuffer(buffer, originalFilename, hints);
      extractedText = parsed.text;
      xlsxStructured = parsed.structured;
    } else if (ext === "pdf") {
      const parsed = await extractPdfText(new Uint8Array(buffer));
      extractedText = Array.isArray(parsed.text) ? parsed.text.join("\n").trim() : String(parsed.text || "").trim();
    } else {
      return {
        records: [],
        extractionMethod: "deterministic",
        extractionStatus: "failed",
        extractionNotes: "Unsupported file format. Please upload PDF, DOCX, or XLSX."
      };
    }
  } catch (err) {
    console.error("Local file parsing error:", err);
    if (ext !== "pdf" || !ai) {
      return {
        records: [],
        extractionMethod: "deterministic",
        extractionStatus: "failed",
        extractionNotes: `Failed to read ${ext.toUpperCase()} contents: ${err instanceof Error ? err.message : "Unknown error"}`
      };
    }
  }
  if (ext === "xlsx" && xlsxStructured.length > 0) {
    return {
      records: xlsxStructured,
      extractionMethod: "deterministic",
      extractionStatus: "processed",
      extractionNotes: `Extracted ${xlsxStructured.length} structured topic record(s) directly from spreadsheet columns. Review before publishing.`
    };
  }
  if (ai) {
    const promptHeader = [
      `You are a Zambian Ministry of Education / Curriculum Development Centre (CDC) syllabus parser.`,
      `Extract ONLY official curriculum topics, subtopics, codes, competencies/outcomes, content areas, skills/values, suggested activities, and assessment guidelines explicitly present in the supplied document ("${originalFilename}").`,
      `CRITICAL: NEVER invent, fabricate, or hallucinate topics, codes, or outcomes that are not present in the document. If a field is not stated, leave the array empty or string blank.`,
      frameworkHint ? `Framework hint: ${frameworkHint}.` : `Identify CBC or OBC from the document.`,
      gradeHint ? `Focus grade: ${gradeHint}.` : `Preserve exact grade/form labels found in the document.`,
      subjectHint ? `Subject hint: ${subjectHint}.` : `Identify subject from the document.`,
      `Preserve exact topic numbering (e.g., "5.14", "4.8.1", "1.2") and syllabus references. Extract up to 25 distinct topics.`
    ].join("\n");
    try {
      const interaction = await withRetry2(async () => {
        if (ext === "pdf" && extractedText.length < 250 && buffer.length <= 16 * 1024 * 1024) {
          return ai.interactions.create({
            model: modelName,
            store: false,
            input: [
              {
                type: "document",
                data: buffer.toString("base64"),
                mime_type: "application/pdf"
              },
              {
                type: "text",
                text: promptHeader
              }
            ],
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: EXTRACTION_JSON_SCHEMA
            }
          });
        }
        return ai.interactions.create({
          model: modelName,
          store: false,
          input: `${promptHeader}

Document text:
${extractedText.slice(0, 55e3)}`,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: EXTRACTION_JSON_SCHEMA
          }
        });
      });
      const rawText = (interaction.output_text ?? "").trim();
      if (rawText) {
        const parsed = JSON.parse(rawText);
        const cleanRecords = (parsed.records ?? []).filter((r) => r && r.topic && r.topic.trim().length > 0).map((r) => ({
          ...r,
          framework: r.framework === "OBC" ? "OBC" : "CBC",
          grade: r.grade?.trim() || gradeHint || "Grade 5",
          subject: r.subject?.trim() || subjectHint || "General Syllabus",
          topicCode: r.topicCode?.trim() || "",
          sourceReference: `${originalFilename}${r.topicCode ? ` \u2014 Code ${r.topicCode}` : ""}`
        }));
        if (cleanRecords.length > 0) {
          return {
            records: cleanRecords,
            extractionMethod: "gemini",
            extractionStatus: "processed",
            extractionNotes: `Extracted ${cleanRecords.length} structured record(s) from ${originalFilename}. Verify against the source document before publishing.`
          };
        }
      }
    } catch (err) {
      console.error("Gemini extraction fallback triggered:", err);
    }
  }
  const deterministicRecords = parsePlainTextDeterministic(
    extractedText,
    originalFilename,
    hints
  );
  if (deterministicRecords.length > 0) {
    return {
      records: deterministicRecords,
      extractionMethod: "deterministic",
      extractionStatus: "processed",
      extractionNotes: `Extracted ${deterministicRecords.length} numbered topic record(s) via local syllabus parser${ai ? " (AI fallback)" : " (AI key not configured)"}. Please review and enrich any missing outcomes before publishing.`
    };
  }
  return {
    records: [],
    extractionMethod: "deterministic",
    extractionStatus: "needs_review",
    extractionNotes: extractedText.length < 100 ? "No selectable text was found in this file (it may be scanned or image-based). Configure GEMINI_API_KEY for scanned PDF extraction or add topics manually." : "Document text was read, but no standard numbered syllabus headings (e.g., 5.14 Topic Name) were detected automatically. You can add structured entries manually in the Admin editor."
  };
}

// server/planningDb.ts
import crypto5 from "crypto";
import fs4 from "fs";
import path5 from "path";
var DATA_DIR3 = path5.resolve(APP_ROOT, "data");
var PLANNING_DB_PATH = path5.join(DATA_DIR3, "planning-db.json");
function ensureDir() {
  fs4.mkdirSync(DATA_DIR3, { recursive: true });
}
function atomicWriteJson2(targetPath, data) {
  ensureDir();
  const tmpPath = `${targetPath}.${crypto5.randomBytes(6).toString("hex")}.tmp`;
  fs4.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
  fs4.renameSync(tmpPath, targetPath);
}
function deriveTitle(doc) {
  if (doc.kind === "individual_work_plan") {
    return `Individual Work Plan \u2014 ${doc.jobHolderName} (${doc.grade})`;
  }
  if (doc.kind === "lesson_plan") {
    return `${doc.subTopic || doc.topic} (${doc.grade})`;
  }
  if (doc.kind === "scheme") {
    return `${doc.subject} \u2014 ${doc.term} Scheme of Work (${doc.grade})`;
  }
  if (doc.kind === "weekly_forecast") {
    return `${doc.subject} Week ${doc.weekNumber} Forecast (${doc.grade})`;
  }
  if (doc.kind === "assessment") {
    return `${doc.examTitle} (${doc.grade})`;
  }
  return `${doc.title} (${doc.grade})`;
}
var PlanningDatabase = class {
  constructor() {
    this.recordIndex = /* @__PURE__ */ new Map();
    this.bySchemeIndex = /* @__PURE__ */ new Map();
    this.byForecastIndex = /* @__PURE__ */ new Map();
    ensureDir();
    this.data = this.load();
    this.rebuildIndexes();
  }
  load() {
    if (!fs4.existsSync(PLANNING_DB_PATH)) {
      const seeded = {
        version: 1,
        updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        profile: DEFAULT_TEACHER_PROFILE,
        records: INITIAL_SAVED_DOCUMENTS.map((doc) => ({
          ...doc,
          version: doc.version ?? 1
        })),
        workLogs: [],
        notifications: []
      };
      atomicWriteJson2(PLANNING_DB_PATH, seeded);
      return seeded;
    }
    try {
      const raw = JSON.parse(fs4.readFileSync(PLANNING_DB_PATH, "utf-8"));
      if (raw && Array.isArray(raw.records)) {
        return {
          version: raw.version || 1,
          updatedAt: raw.updatedAt || (/* @__PURE__ */ new Date()).toISOString(),
          profile: { ...DEFAULT_TEACHER_PROFILE, ...raw.profile ?? {} },
          records: raw.records,
          workLogs: Array.isArray(raw.workLogs) ? raw.workLogs : [],
          notifications: Array.isArray(raw.notifications) ? raw.notifications : []
        };
      }
    } catch (err) {
      console.error("Failed to load planning DB, reinitializing:", err);
    }
    const fallback = {
      version: 1,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      profile: DEFAULT_TEACHER_PROFILE,
      records: INITIAL_SAVED_DOCUMENTS.map((doc) => ({ ...doc, version: 1 })),
      workLogs: [],
      notifications: []
    };
    atomicWriteJson2(PLANNING_DB_PATH, fallback);
    return fallback;
  }
  rebuildIndexes() {
    this.recordIndex.clear();
    this.bySchemeIndex.clear();
    this.byForecastIndex.clear();
    for (const rec of this.data.records) {
      this.recordIndex.set(rec.id, rec);
      if (rec.schemeId) {
        if (!this.bySchemeIndex.has(rec.schemeId)) {
          this.bySchemeIndex.set(rec.schemeId, /* @__PURE__ */ new Set());
        }
        this.bySchemeIndex.get(rec.schemeId).add(rec.id);
      }
      if (rec.forecastId) {
        if (!this.byForecastIndex.has(rec.forecastId)) {
          this.byForecastIndex.set(rec.forecastId, /* @__PURE__ */ new Set());
        }
        this.byForecastIndex.get(rec.forecastId).add(rec.id);
      }
    }
  }
  save() {
    this.data.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    this.data.version = (this.data.version || 1) + 1;
    atomicWriteJson2(PLANNING_DB_PATH, this.data);
  }
  // ==================== PROFILE ====================
  getProfile() {
    return this.data.profile;
  }
  saveProfile(patch) {
    this.data.profile = {
      ...this.data.profile,
      ...patch
    };
    this.save();
    return this.data.profile;
  }
  // ==================== TEACHING RECORDS (CENTRAL) ====================
  listRecords(filter) {
    const q = (filter?.q ?? "").trim().toLowerCase();
    return this.data.records.filter((r) => {
      if (filter?.type && r.type !== filter.type) return false;
      if (filter?.schemeId && r.schemeId !== filter.schemeId) return false;
      if (filter?.forecastId && r.forecastId !== filter.forecastId) return false;
      if (filter?.grade && r.grade !== filter.grade) return false;
      if (filter?.subject && r.subject.toLowerCase() !== filter.subject.toLowerCase()) {
        return false;
      }
      if (filter?.framework && r.framework !== filter.framework) return false;
      if (q) {
        const hit = r.title.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q) || r.grade.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  getRecord(id) {
    return this.recordIndex.get(id) ?? null;
  }
  createRecord(input) {
    const validSchemeId = input.schemeId && this.recordIndex.has(input.schemeId) ? input.schemeId : void 0;
    const validForecastId = input.forecastId && this.recordIndex.has(input.forecastId) ? input.forecastId : void 0;
    const validLessonPlanId = input.lessonPlanId && this.recordIndex.has(input.lessonPlanId) ? input.lessonPlanId : void 0;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const id = input.id && input.id.trim() ? input.id.trim() : `doc-${input.type}-${crypto5.randomBytes(5).toString("hex")}`;
    const existing = this.recordIndex.get(id);
    if (existing) {
      return this.updateRecord(id, {
        title: input.title,
        subject: input.subject,
        grade: input.grade,
        framework: input.framework,
        content: input.content,
        schemeId: validSchemeId ?? existing.schemeId,
        weekNumber: input.weekNumber ?? existing.weekNumber,
        forecastId: validForecastId ?? existing.forecastId,
        dayOfWeek: input.dayOfWeek ?? existing.dayOfWeek,
        lessonPlanId: validLessonPlanId ?? existing.lessonPlanId,
        sourceTopicIds: input.sourceTopicIds ?? existing.sourceTopicIds,
        sourceOutcomeIds: input.sourceOutcomeIds ?? existing.sourceOutcomeIds
      }).record;
    }
    const record = {
      id,
      type: input.type,
      title: input.title?.trim() || deriveTitle(input.content),
      subject: input.subject,
      grade: input.grade,
      framework: input.framework,
      createdAt: now,
      updatedAt: now,
      version: 1,
      schemeId: validSchemeId,
      weekNumber: input.weekNumber,
      forecastId: validForecastId,
      dayOfWeek: input.dayOfWeek,
      lessonPlanId: validLessonPlanId,
      sourceTopicIds: input.sourceTopicIds,
      sourceOutcomeIds: input.sourceOutcomeIds,
      needsSync: false,
      content: input.content
    };
    this.data.records.unshift(record);
    this.rebuildIndexes();
    this.save();
    return record;
  }
  updateRecord(id, patch) {
    const idx = this.data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const current = this.data.records[idx];
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const nextVersion = (current.version ?? 1) + 1;
    const nextContent = patch.content ?? current.content;
    const updated = {
      ...current,
      ...patch,
      id: current.id,
      title: patch.title?.trim() || deriveTitle(nextContent),
      content: nextContent,
      version: nextVersion,
      updatedAt: now
    };
    this.data.records[idx] = updated;
    const affectedIds = [];
    let notification;
    if (current.type === "scheme") {
      const linkedIds = Array.from(this.bySchemeIndex.get(id) ?? []);
      const cascadeSet = new Set(linkedIds);
      for (const fId of linkedIds) {
        const sub = this.byForecastIndex.get(fId);
        if (sub) {
          for (const lpId of sub) cascadeSet.add(lpId);
        }
      }
      for (const affId of cascadeSet) {
        const affIdx = this.data.records.findIndex((r) => r.id === affId);
        if (affIdx < 0) continue;
        this.data.records[affIdx] = {
          ...this.data.records[affIdx],
          needsSync: true,
          syncNotice: `Parent Scheme of Work ("${updated.title}") was updated to v${nextVersion}. Review to align dates, topics, or outcomes.`
        };
        affectedIds.push(affId);
      }
      if (affectedIds.length > 0) {
        notification = {
          id: `ntf-${crypto5.randomBytes(5).toString("hex")}`,
          severity: "warning",
          title: "Scheme of Work Updated \u2014 Linked Plans Affected",
          message: `"${updated.title}" (v${nextVersion}) was modified. ${affectedIds.length} linked weekly forecast(s) / lesson plan(s) may need review.`,
          sourceDocumentId: id,
          affectedDocumentIds: affectedIds,
          dismissed: false,
          createdAt: now
        };
        this.data.notifications.unshift(notification);
        if (this.data.notifications.length > 100) {
          this.data.notifications = this.data.notifications.slice(0, 100);
        }
      }
    } else if (current.type === "weekly_forecast") {
      const linkedPlans = Array.from(this.byForecastIndex.get(id) ?? []);
      for (const lpId of linkedPlans) {
        const lpIdx = this.data.records.findIndex((r) => r.id === lpId);
        if (lpIdx < 0) continue;
        this.data.records[lpIdx] = {
          ...this.data.records[lpIdx],
          needsSync: true,
          syncNotice: `Parent Weekly Forecast ("${updated.title}") was updated to v${nextVersion}. Review this lesson plan for alignment.`
        };
        affectedIds.push(lpId);
      }
      if (affectedIds.length > 0) {
        notification = {
          id: `ntf-${crypto5.randomBytes(5).toString("hex")}`,
          severity: "info",
          title: "Weekly Forecast Updated \u2014 Lesson Plans Affected",
          message: `"${updated.title}" (v${nextVersion}) was updated. ${affectedIds.length} linked lesson plan(s) have been flagged for review.`,
          sourceDocumentId: id,
          affectedDocumentIds: affectedIds,
          dismissed: false,
          createdAt: now
        };
        this.data.notifications.unshift(notification);
      }
    }
    this.rebuildIndexes();
    this.save();
    return { record: updated, affectedIds, notification };
  }
  acknowledgeSync(id) {
    const idx = this.data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    this.data.records[idx] = {
      ...this.data.records[idx],
      needsSync: false,
      syncNotice: void 0
    };
    this.rebuildIndexes();
    this.save();
    return this.data.records[idx];
  }
  deleteRecord(id) {
    const prev = this.data.records.length;
    this.data.records = this.data.records.filter((r) => r.id !== id);
    if (this.data.records.length !== prev) {
      this.rebuildIndexes();
      this.save();
      return true;
    }
    return false;
  }
  // ==================== NOTIFICATIONS ====================
  listNotifications(includeDismissed = false) {
    return this.data.notifications.filter((n) => includeDismissed || !n.dismissed);
  }
  dismissNotification(id) {
    const idx = this.data.notifications.findIndex((n) => n.id === id);
    if (idx < 0) return false;
    this.data.notifications[idx] = { ...this.data.notifications[idx], dismissed: true };
    this.save();
    return true;
  }
  // ==================== RECORDS OF WORK ====================
  listWorkLogs(filter) {
    return this.data.workLogs.filter((entry) => {
      if (filter?.schemeId && entry.schemeId !== filter.schemeId) return false;
      if (filter?.grade && entry.grade !== filter.grade) return false;
      if (filter?.subject && entry.subject.toLowerCase() !== filter.subject.toLowerCase()) {
        return false;
      }
      if (filter?.status && entry.status !== filter.status) return false;
      return true;
    }).sort((a, b) => {
      if (a.weekNumber !== b.weekNumber) return a.weekNumber - b.weekNumber;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }
  syncWorkLogsFromScheme(schemeId) {
    const schemeRec = this.recordIndex.get(schemeId);
    if (!schemeRec || schemeRec.content.kind !== "scheme") {
      throw new Error("Selected Scheme of Work was not found.");
    }
    const scheme = schemeRec.content;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    let createdCount = 0;
    const linkedForecasts = this.listRecords({
      type: "weekly_forecast",
      schemeId
    });
    const forecastByWeek = /* @__PURE__ */ new Map();
    for (const f of linkedForecasts) {
      const fContent = f.content;
      if (fContent.weekNumber) forecastByWeek.set(fContent.weekNumber, f);
    }
    for (const row of scheme.rows) {
      if (row.isMilestoneRow) continue;
      const existing = this.data.workLogs.find(
        (w) => w.schemeId === schemeId && w.weekNumber === row.week
      );
      if (existing) continue;
      const matchedForecast = forecastByWeek.get(row.week);
      const entry = {
        id: `rowlog-${crypto5.randomBytes(5).toString("hex")}`,
        schemeId,
        forecastId: matchedForecast?.id,
        framework: scheme.framework,
        grade: scheme.grade,
        subject: scheme.subject,
        term: scheme.term,
        academicYear: scheme.year,
        weekNumber: row.week,
        plannedDate: row.date || `Week ${row.week}`,
        topic: row.topic,
        subTopic: row.subTopic,
        specificOutcome: row.specificOutcome || row.specificCompetences || "",
        status: "planned",
        dateTaught: "",
        challengesEncountered: "",
        remedialActivities: "",
        teacherRemarks: row.remarks || "",
        createdAt: now,
        updatedAt: now
      };
      this.data.workLogs.push(entry);
      createdCount++;
    }
    if (createdCount > 0) this.save();
    return {
      entries: this.listWorkLogs({ schemeId }),
      createdCount
    };
  }
  createWorkLogEntry(input) {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const entry = {
      ...input,
      id: `rowlog-${crypto5.randomBytes(5).toString("hex")}`,
      createdAt: now,
      updatedAt: now
    };
    this.data.workLogs.push(entry);
    this.save();
    return entry;
  }
  updateWorkLogEntry(id, patch) {
    const idx = this.data.workLogs.findIndex((w) => w.id === id);
    if (idx < 0) return null;
    const current = this.data.workLogs[idx];
    const updated = {
      ...current,
      ...patch,
      id: current.id,
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.data.workLogs[idx] = updated;
    this.save();
    return updated;
  }
  deleteWorkLogEntry(id) {
    const prev = this.data.workLogs.length;
    this.data.workLogs = this.data.workLogs.filter((w) => w.id !== id);
    if (this.data.workLogs.length !== prev) {
      this.save();
      return true;
    }
    return false;
  }
  getProgressionSummary() {
    let schemes = 0;
    let forecasts = 0;
    let lessonPlans = 0;
    let lessonNotes = 0;
    let assessments = 0;
    for (const r of this.data.records) {
      if (r.type === "scheme") schemes++;
      else if (r.type === "weekly_forecast") forecasts++;
      else if (r.type === "lesson_plan") lessonPlans++;
      else if (r.type === "lesson_notes") lessonNotes++;
      else if (r.type === "assessment" || r.type === "sba") assessments++;
    }
    return {
      schemes,
      forecasts,
      lessonPlans,
      lessonNotes,
      assessments,
      workLogEntries: this.data.workLogs.length,
      completedWorkLogs: this.data.workLogs.filter((w) => w.status === "completed").length,
      pendingNotifications: this.data.notifications.filter((n) => !n.dismissed).length
    };
  }
};
var planningDb = new PlanningDatabase();

// server.ts
var __filename = fileURLToPath2(import.meta.url);
var __dirname = path6.dirname(__filename);
dotenv.config({ path: path6.resolve(__dirname, ".env") });
dotenv.config();
var RAW_PORT = (process.env.PORT || "").trim();
var PORT = RAW_PORT ? /^\d+$/.test(RAW_PORT) ? Number(RAW_PORT) : RAW_PORT : 3e3;
var MODEL_NAME = "gemini-helium";
var CDC_BASE_URL = "https://library.cdcrepository.info";
var CDC_CACHE_DIR = path6.resolve(__dirname, ".cdc-cache");
var STATIC_CATALOG_PATH = fs5.existsSync(path6.resolve(__dirname, "src/data/cdcLibraryCatalog.json")) ? path6.resolve(__dirname, "src/data/cdcLibraryCatalog.json") : path6.resolve(__dirname, "data/cdcLibraryCatalog.json");
async function verifyAppCaller(req) {
  const { token } = extractSessionToken(req);
  if (!token) return null;
  const user = await appDb.validateSession(token);
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email,
    emailVerified: true,
    isAdmin: user.role === "admin"
  };
}
var ALLOWED_DOC_TYPES = [
  "individual_work_plan",
  "scheme",
  "lesson_plan",
  "weekly_forecast",
  "assessment",
  "lesson_notes",
  "activity_sheet",
  "content_map",
  "analysis_grid",
  "sba",
  "records_of_work",
  "teaching_resources"
];
var ALLOWED_FRAMEWORKS = ["CBC", "OBC"];
var ALLOWED_TERMS = ["Term 1", "Term 2", "Term 3"];
var ALLOWED_UPLOAD_EXTS = /* @__PURE__ */ new Set([".pdf", ".docx", ".xlsx"]);
var ALLOWED_UPLOAD_MIMES = /* @__PURE__ */ new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream"
  // Some browsers send this for docx/xlsx
]);
var upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024
    // 20 MB
  },
  fileFilter: (_req, file, cb) => {
    const ext = path6.extname(file.originalname || "").toLowerCase();
    if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
      cb(new Error("Only PDF (.pdf), Word (.docx), and Excel (.xlsx) files are allowed."));
      return;
    }
    if (!ALLOWED_UPLOAD_MIMES.has(file.mimetype)) {
      cb(new Error("Invalid file MIME type for curriculum upload."));
      return;
    }
    cb(null, true);
  }
});
function clampStr(value, maxLen, fallback = "") {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, maxLen);
}
function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}
function sanitizeLogoDataUrl(value) {
  if (typeof value !== "string") return void 0;
  const trimmed = value.trim();
  if (!trimmed) return void 0;
  if (trimmed.length > 45e4) return void 0;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed;
  }
  return void 0;
}
function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function isTransientError(err) {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes("503") || msg.includes("UNAVAILABLE") || msg.includes("overloaded") || msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("ECONNRESET") || msg.includes("ETIMEDOUT") || msg.includes("fetch failed");
}
async function withRetry(fn, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        const delayMs = Math.min(6e3, 900 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 350));
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
function formatWeekDateRange(termStartDate, weekIndex) {
  if (!termStartDate) return `Week ${weekIndex + 1}`;
  const start = /* @__PURE__ */ new Date(`${termStartDate}T00:00:00`);
  if (Number.isNaN(start.getTime())) return `Week ${weekIndex + 1}`;
  const monday = new Date(start);
  monday.setDate(start.getDate() + weekIndex * 7);
  const friday = new Date(monday);
  friday.setDate(monday.getDate() + 4);
  const fmt = (d) => d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  return `${fmt(monday)} \u2013 ${fmt(friday)}`;
}
function buildSystemInstruction(framework) {
  const frameworkGuidance = framework === "CBC" ? "Follow the Zambia Education Curriculum Framework (Competence-Based Curriculum - CBC) by the Curriculum Development Centre (CDC) and Ministry of Education (MoE). Use CBC terminology: Specific Competences, Learning Activities, Expected Standards, Core Values, Cross-Cutting Issues, and learner-centred inquiry pedagogies. Never use obsolete OBC phrasing where CBC applies." : "Follow the Zambian Outcome-Based Curriculum (OBC) by CDC and the Ministry of Education (MoE). Use OBC terminology: Specific Learning Outcomes, Instructional Objectives, Lesson Goals, Prerequisite Knowledge, and structured teacher-guided progression. Never substitute CBC terms when OBC is selected.";
  return [
    "You are an expert Zambian Ministry of Education (MoE) Curriculum Specialist and Senior Examiner.",
    frameworkGuidance,
    "STRICT CURRICULUM GROUNDING RULE: When official curriculum records or upstream planning documents (Scheme of Work, Weekly Forecast, Lesson Plan) are provided in the prompt, you MUST align strictly to those provided topics, subtopics, topic codes, and specific learning outcomes/competencies. Do NOT invent, rename, or fabricate official curriculum topics or syllabus codes.",
    "ZAMBIAN PERSONALISATION & INCLUSION: Tailor every document to the selected grade level using locally available Zambian teaching aids (bottle tops, sticks, manila charts, chalkboard, local market items, school garden plots), authentic Zambian examples (Kwacha ZMW / K, districts, local agriculture, civic life), inclusive teaching strategies for diverse/SEN learners, differentiated learner activities, remedial teaching suggestions for struggling learners, enrichment tasks for fast finishers, and competency-based assessment checks.",
    "Keep output formal, practical, ready-to-print for Head Teacher / HOD inspection, and completely free of markdown asterisks inside JSON fields."
  ].join(" ");
}
function formatCurriculumContextBlock(ctx) {
  if (!ctx || ctx.topics.length === 0) return "";
  const lines = [
    "--- OFFICIAL CENTRAL CURRICULUM DATABASE CONTEXT (LOCKED REFERENCE) ---",
    `Framework: ${ctx.framework} | Grade: ${ctx.grade} | Subject: ${ctx.subject}`
  ];
  for (const t of ctx.topics.slice(0, 20)) {
    lines.push(
      `TOPIC [${t.code || "REF"}]: ${t.topic} (Source: ${t.sourceReference})`
    );
    if (t.competences.length) lines.push(`  Core Competences: ${t.competences.join(", ")}`);
    if (t.values.length) lines.push(`  Values: ${t.values.join(", ")}`);
    if (t.crossCuttingIssues.length) lines.push(`  Cross-Cutting Issues: ${t.crossCuttingIssues.join(", ")}`);
    if (t.recommendedAids.length) lines.push(`  Recommended Aids: ${t.recommendedAids.join(", ")}`);
    for (const s of t.subtopics.slice(0, 12)) {
      lines.push(`  SUBTOPIC [${s.code || "SUB"}]: ${s.title}`);
      for (const o of s.outcomes.slice(0, 8)) {
        lines.push(`    OUTCOME/COMPETENCY [${o.code || "OUT"}]: ${o.description}`);
        if (o.contentAreas.length) lines.push(`      Content: ${o.contentAreas.join("; ")}`);
        if (o.skillsValues.length) lines.push(`      Skills/Values: ${o.skillsValues.join("; ")}`);
        if (o.suggestedActivities.length) lines.push(`      Suggested Activities: ${o.suggestedActivities.join("; ")}`);
        if (o.assessmentGuidelines.length) lines.push(`      Assessment Guidelines: ${o.assessmentGuidelines.join("; ")}`);
      }
    }
  }
  lines.push("--- END OF OFFICIAL CURRICULUM CONTEXT ---");
  return lines.join("\n");
}
function getSchemaForDocType(type) {
  if (type === "individual_work_plan") {
    return {
      type: "object",
      properties: {
        kind: { type: "string" },
        schoolName: { type: "string" },
        jobHolderName: { type: "string" },
        workPlanPeriod: { type: "string" },
        jobTitle: { type: "string" },
        tsNumber: { type: "string" },
        employeeNumber: { type: "string" },
        departmentSection: { type: "string" },
        jobPurpose: { type: "string" },
        grade: { type: "string" },
        subject: { type: "string" },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              keyResultArea: { type: "string" },
              principalAccountabilities: { type: "array", items: { type: "string" } },
              targetsPerformanceStandards: { type: "array", items: { type: "string" } },
              scheduleOfActivities: { type: "array", items: { type: "string" } },
              rating: { type: "string" }
            },
            required: [
              "keyResultArea",
              "principalAccountabilities",
              "targetsPerformanceStandards",
              "scheduleOfActivities",
              "rating"
            ]
          }
        },
        supervisorName: { type: "string" },
        countersigningOfficerName: { type: "string" }
      },
      required: [
        "kind",
        "schoolName",
        "jobHolderName",
        "workPlanPeriod",
        "jobTitle",
        "tsNumber",
        "employeeNumber",
        "departmentSection",
        "jobPurpose",
        "grade",
        "subject",
        "rows",
        "supervisorName",
        "countersigningOfficerName"
      ]
    };
  }
  if (type === "scheme") {
    return {
      type: "object",
      properties: {
        kind: { type: "string" },
        schoolName: { type: "string" },
        province: { type: "string" },
        district: { type: "string" },
        teacherName: { type: "string" },
        tsNumber: { type: "string" },
        subject: { type: "string" },
        grade: { type: "string" },
        framework: { type: "string" },
        term: { type: "string" },
        year: { type: "string" },
        weeksCount: { type: "integer" },
        lessonsPerWeek: { type: "integer" },
        availablePeriods: { type: "integer" },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              week: { type: "integer" },
              date: { type: "string" },
              isMilestoneRow: { type: "boolean" },
              milestoneLabel: { type: "string" },
              topic: { type: "string" },
              subTopic: { type: "string" },
              specificOutcome: { type: "string" },
              specificCompetences: { type: "string" },
              content: { type: "string" },
              learningActivities: { type: "array", items: { type: "string" } },
              expectedStandard: { type: "string" },
              tlMethods: { type: "string" },
              tlMaterials: { type: "string" },
              assessmentMethods: { type: "string" },
              references: { type: "string" },
              remarks: { type: "string" }
            },
            required: [
              "week",
              "date",
              "isMilestoneRow",
              "milestoneLabel",
              "topic",
              "subTopic",
              "specificOutcome",
              "specificCompetences",
              "content",
              "learningActivities",
              "expectedStandard",
              "tlMethods",
              "tlMaterials",
              "assessmentMethods",
              "references",
              "remarks"
            ]
          }
        }
      },
      required: [
        "kind",
        "schoolName",
        "province",
        "district",
        "teacherName",
        "tsNumber",
        "subject",
        "grade",
        "framework",
        "term",
        "year",
        "rows"
      ]
    };
  }
  if (type === "lesson_plan") {
    return {
      type: "object",
      properties: {
        kind: { type: "string" },
        schoolName: { type: "string" },
        teacherName: { type: "string" },
        date: { type: "string" },
        time: { type: "string" },
        grade: { type: "string" },
        subject: { type: "string" },
        framework: { type: "string" },
        durationMinutes: { type: "integer" },
        noOfPupils: { type: "string" },
        topic: { type: "string" },
        subTopic: { type: "string" },
        learningOutcomes: { type: "array", items: { type: "string" } },
        learningObjective: { type: "string" },
        lessonGoal: { type: "string" },
        rationale: { type: "string" },
        prerequisiteKnowledge: { type: "string" },
        references: { type: "string" },
        textbookReferences: { type: "string" },
        teachingAids: { type: "string" },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              contentStage: { type: "string" },
              durationMinutes: { type: "integer" },
              teacherActivity: { type: "string" },
              learnersActivity: { type: "string" },
              method: { type: "string" }
            },
            required: [
              "contentStage",
              "durationMinutes",
              "teacherActivity",
              "learnersActivity",
              "method"
            ]
          }
        },
        homeworkQuestions: { type: "array", items: { type: "string" } },
        homeworkInstructions: { type: "string" },
        homeworkDue: { type: "string" },
        assessment: { type: "string" },
        conclusion: { type: "string" },
        reflection: { type: "string" },
        inclusiveStrategies: { type: "array", items: { type: "string" } },
        differentiatedActivities: { type: "array", items: { type: "string" } },
        remedialSuggestions: { type: "array", items: { type: "string" } },
        enrichmentActivities: { type: "array", items: { type: "string" } }
      },
      required: [
        "kind",
        "schoolName",
        "teacherName",
        "date",
        "time",
        "grade",
        "subject",
        "framework",
        "durationMinutes",
        "noOfPupils",
        "topic",
        "subTopic",
        "learningOutcomes",
        "learningObjective",
        "lessonGoal",
        "rationale",
        "prerequisiteKnowledge",
        "references",
        "textbookReferences",
        "teachingAids",
        "steps",
        "homeworkQuestions",
        "homeworkInstructions",
        "homeworkDue",
        "assessment",
        "conclusion",
        "reflection",
        "inclusiveStrategies",
        "differentiatedActivities",
        "remedialSuggestions",
        "enrichmentActivities"
      ]
    };
  }
  if (type === "weekly_forecast") {
    return {
      type: "object",
      properties: {
        kind: { type: "string" },
        schoolName: { type: "string" },
        teacherName: { type: "string" },
        tsNumber: { type: "string" },
        weekBeginning: { type: "string" },
        weekEnding: { type: "string" },
        subject: { type: "string" },
        grade: { type: "string" },
        framework: { type: "string" },
        term: { type: "string" },
        weekNumber: { type: "integer" },
        year: { type: "string" },
        content: { type: "string" },
        suggestedActivities: { type: "array", items: { type: "string" } },
        assessmentMethods: { type: "string" },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: {
              day: { type: "string" },
              topic: { type: "string" },
              subTopic: { type: "string" },
              specificOutcomes: { type: "string" },
              teachingLearningMaterials: { type: "array", items: { type: "string" } },
              references: { type: "array", items: { type: "string" } },
              tlTechniquesStrategies: { type: "array", items: { type: "string" } },
              teachingAndLearningAids: { type: "array", items: { type: "string" } },
              recordsOfWork: { type: "string" },
              remarks: { type: "string" }
            },
            required: [
              "day",
              "topic",
              "subTopic",
              "specificOutcomes",
              "teachingLearningMaterials",
              "references",
              "tlTechniquesStrategies",
              "teachingAndLearningAids",
              "recordsOfWork",
              "remarks"
            ]
          }
        }
      },
      required: [
        "kind",
        "schoolName",
        "teacherName",
        "tsNumber",
        "weekBeginning",
        "weekEnding",
        "subject",
        "grade",
        "framework",
        "term",
        "weekNumber",
        "year",
        "content",
        "suggestedActivities",
        "assessmentMethods",
        "rows"
      ]
    };
  }
  if (type === "assessment") {
    return {
      type: "object",
      properties: {
        kind: { type: "string" },
        schoolName: { type: "string" },
        examTitle: { type: "string" },
        subject: { type: "string" },
        grade: { type: "string" },
        term: { type: "string" },
        durationLabel: { type: "string" },
        totalMarks: { type: "integer" },
        instructions: { type: "array", items: { type: "string" } },
        sectionAMarks: { type: "integer" },
        sectionBMarks: { type: "integer" },
        sectionA: {
          type: "array",
          items: {
            type: "object",
            properties: {
              number: { type: "integer" },
              question: { type: "string" },
              options: {
                type: "object",
                properties: {
                  A: { type: "string" },
                  B: { type: "string" },
                  C: { type: "string" },
                  D: { type: "string" }
                },
                required: ["A", "B", "C", "D"]
              },
              correctOption: { type: "string" },
              explanation: { type: "string" }
            },
            required: ["number", "question", "options", "correctOption", "explanation"]
          }
        },
        sectionB: {
          type: "array",
          items: {
            type: "object",
            properties: {
              number: { type: "integer" },
              marks: { type: "integer" },
              prompt: { type: "string" },
              answerGuide: { type: "string" },
              explanation: { type: "string" }
            },
            required: ["number", "marks", "prompt", "answerGuide", "explanation"]
          }
        },
        flexibleItems: {
          type: "array",
          items: {
            type: "object",
            properties: {
              number: { type: "integer" },
              questionType: { type: "string" },
              marks: { type: "integer" },
              prompt: { type: "string" },
              options: { type: "array", items: { type: "string" } },
              linkedOutcome: { type: "string" },
              answerGuide: { type: "string" },
              markingScheme: { type: "string" }
            },
            required: [
              "number",
              "questionType",
              "marks",
              "prompt",
              "linkedOutcome",
              "answerGuide",
              "markingScheme"
            ]
          }
        }
      },
      required: [
        "kind",
        "schoolName",
        "examTitle",
        "subject",
        "grade",
        "term",
        "durationLabel",
        "totalMarks",
        "instructions",
        "sectionAMarks",
        "sectionBMarks",
        "sectionA",
        "sectionB",
        "flexibleItems"
      ]
    };
  }
  return {
    type: "object",
    properties: {
      kind: { type: "string" },
      schoolName: { type: "string" },
      teacherName: { type: "string" },
      subject: { type: "string" },
      grade: { type: "string" },
      framework: { type: "string" },
      term: { type: "string" },
      year: { type: "string" },
      topic: { type: "string" },
      subTopic: { type: "string" },
      title: { type: "string" },
      subtitle: { type: "string" },
      summary: { type: "string" },
      sections: {
        type: "array",
        items: {
          type: "object",
          properties: {
            heading: { type: "string" },
            items: { type: "array", items: { type: "string" } }
          },
          required: ["heading", "items"]
        }
      },
      tableColumns: { type: "array", items: { type: "string" } },
      tableRows: {
        type: "array",
        items: { type: "array", items: { type: "string" } }
      }
    },
    required: [
      "kind",
      "schoolName",
      "teacherName",
      "subject",
      "grade",
      "framework",
      "term",
      "year",
      "topic",
      "subTopic",
      "title",
      "subtitle",
      "summary",
      "sections",
      "tableColumns",
      "tableRows"
    ]
  };
}
function buildGenerationPrompt(payload) {
  const {
    type,
    framework,
    grade,
    subject,
    topic,
    subTopic,
    specificOutcome = "",
    assessmentSchedule = "Week 5 Mid-Term & Weeks 12\u201313 End-of-Term Exams",
    weeksCount = 13,
    lessonsPerWeek = 5,
    availablePeriods = 65,
    termStartDate = "",
    weekNumber = 7,
    durationMinutes = 40,
    eczLevel = "End-of-Term Assessment",
    totalMarks = 50,
    classroomContext,
    customNotes,
    curriculumContext,
    profile
  } = payload;
  const activeTerm = profile.currentTerm || "Term 1";
  const contextBlock = classroomContext.length > 0 ? `Classroom constraints & pedagogy preferences: ${classroomContext.join(", ")}.` : "";
  const notesBlock = customNotes ? `Additional teacher notes: ${customNotes}` : "";
  const officialContext = formatCurriculumContextBlock(curriculumContext);
  if (type === "individual_work_plan") {
    return `Generate an official Zambian INDIVIDUAL WORK PLAN (for staff appraisal) in JSON.
School: ${profile.schoolName}.
Job Holder Name: ${profile.teacherName}, Job Title: ${profile.jobTitle || "CLASS TEACHER"}, TS No: ${profile.tsNumber}, Employee No: ${profile.employeeNumber || ""}, Department/Section: ${profile.department}.
Work Plan Period: 1ST JANUARY ${profile.academicYear} TO 31ST DECEMBER ${profile.academicYear}.
Grade/Class Focus: ${grade}, Subject Focus: ${subject}.
Job Purpose: "To teach effectively in order to impart relevant knowledge, skills, values and attitudes to learners."
Include 4 exact Key Result Area rows: "PLANNING", "TEACHING", "CLASS MANAGEMENT", and "ASSESSMENT".
Each row must list concise, realistic Principal Accountabilities, measurable Targets/Performance Standards for ${profile.academicYear} (${grade}, ${subject}), and Schedule of Activities. Leave rating as "". Leave supervisorName as "" and countersigningOfficerName as "Head Teacher".
${officialContext}
${contextBlock} ${notesBlock}`;
  }
  if (type === "scheme") {
    const weekDates = Array.from(
      { length: weeksCount },
      (_, i) => `Week ${i + 1}: ${formatWeekDateRange(termStartDate, i)}`
    ).join("; ");
    const weeklyPlan = Array.isArray(payload.weeklyTopicPlan) ? payload.weeklyTopicPlan.filter((w) => w && w.week >= 1 && w.week <= weeksCount && w.topic.trim()) : [];
    const hasTeacherWeeklyPlan = weeklyPlan.length > 0;
    const weeklyPlanBlock = hasTeacherWeeklyPlan ? `TEACHER'S EXACT PER-WEEK TOPIC ASSIGNMENTS (STRICTLY FOLLOW \u2014 DO NOT REDISTRIBUTE OR SWAP):
${Array.from({ length: weeksCount }, (_, i) => {
      const wk = i + 1;
      const assigned = weeklyPlan.find((w) => w.week === wk);
      if (!assigned) {
        return `- Week ${wk}: [Leave BLANK / "" \u2014 topic to be selected by teacher]`;
      }
      return assigned.isMilestone ? `- Week ${wk}: MILESTONE -> "${assigned.topic}" (set isMilestoneRow: true, milestoneLabel: "${assigned.topic}")` : `- Week ${wk}: "${assigned.topic}"`;
    }).join("\n")}` : `NO per-week topics were pre-assigned by the teacher. DO NOT distribute all syllabus topics evenly across weeks. Only use selected topic(s): ${topic && !topic.toLowerCase().includes("teacher-selected") && !topic.toLowerCase().includes("full syllabus") ? `${topic}${subTopic ? ` (${subTopic})` : ""}` : 'leave unassigned teaching weeks blank ("") so the teacher can choose the exact topic per week'}.`;
    return `Generate a clean, practical Zambian SCHEME OF WORK in JSON with EXACTLY ${weeksCount} sequential rows (week 1 to ${weeksCount}) covering the 11 required columns:
1. Week (week)
2. Date (date \u2014 use these exact ranges: ${weekDates})
3. Topic (topic \u2014 preserve exact syllabus numbering from the Official Curriculum Context below)
4. Subtopic (subTopic)
5. Specific outcome or competency (specificOutcome AND mirror into specificCompetences)
6. Content (content \u2014 concise key knowledge/concepts)
7. Teaching and learning activities (learningActivities \u2014 2 to 3 concise learner-centred bullet strings)
8. Teaching and learning materials (tlMaterials)
9. Assessment methods (assessmentMethods)
10. References (references \u2014 include CDC syllabus code/reference + realistic Zambian textbook/module)
11. Remarks (remarks \u2014 leave empty string "" for teacher's post-lesson remarks)

School: ${profile.schoolName}, Province: ${profile.province}, District: ${profile.district}, Teacher: ${profile.teacherName}, TS Number: ${profile.tsNumber}.
Subject: ${subject}, Grade: ${grade}, Curriculum: ${framework}, Term: ${activeTerm}, Academic Year: ${profile.academicYear}.
Teaching Schedule: ${weeksCount} teaching weeks, ${lessonsPerWeek} lessons per week, ${availablePeriods} available teaching periods total.
Assessment Schedule: ${assessmentSchedule}.
${weeklyPlanBlock}
IMPORTANT: For any week marked [Leave BLANK / ""], set isMilestoneRow: false, milestoneLabel: "", topic: "", subTopic: "", specificOutcome: "", specificCompetences: "", content: "", learningActivities: [], tlMaterials: "", assessmentMethods: "", references: "", remarks: "" so the teacher chooses their own topic.
For milestone weeks, set isMilestoneRow: true, milestoneLabel to the milestone label, topic to that label, and remarks to "".
For assigned teaching weeks, set isMilestoneRow: false, milestoneLabel: "", fill the pedagogical columns concisely from the Official Curriculum Context below (never inventing official syllabus codes), plus fill expectedStandard and tlMethods briefly for backwards compatibility.
${officialContext}
${contextBlock} ${notesBlock}`;
  }
  const sourceDocBlock = payload.sourceDocumentContent ? `
--- UPSTREAM PLANNING DOCUMENT CONTEXT (AUTO-RETRIEVED) ---
${JSON.stringify(
    payload.sourceDocumentContent
  ).slice(0, 4500)}
--- END OF UPSTREAM DOCUMENT ---
` : "";
  if (type === "lesson_plan") {
    const totalPupils = profile.defaultBoys + profile.defaultGirls;
    const outcomeFocus = specificOutcome ? `Main Learning Outcome: ${specificOutcome}.` : "";
    return `Generate a SIMPLE, STRAIGHTFORWARD, ready-to-teach daily Zambian LESSON PLAN in JSON.
Keep every sentence short, clear, and direct so a teacher can scan and teach straight from the page. Avoid long academic paragraphs or jargon.
School: ${profile.schoolName}, Teacher: ${profile.teacherName}, Date: ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}, Time: "08:00 hrs".
Grade: ${grade}, Subject: ${subject}, Framework: ${framework}, Duration: ${durationMinutes} Minutes, No. of Pupils: "${totalPupils} (${profile.defaultBoys} Boys, ${profile.defaultGirls} Girls)".
Topic: ${topic}. Sub-Topic: ${subTopic || topic}.
${outcomeFocus}
Required fields (keep concise and practical):
- learningOutcomes: 1 to 2 short bullet items aligned to the syllabus
- learningObjective: 1 clear sentence starting with "By the end of the lesson, learners will be able to..."
- lessonGoal: keep concise (1 short sentence matching the objective)
- rationale: 1 short sentence on why the topic matters in everyday life
- prerequisiteKnowledge: 1 short sentence on what learners already know
- references: short official syllabus reference
- textbookReferences: short Pupil's Book / Teacher's Guide line
- teachingAids: short comma-separated list of simple classroom aids
- steps: EXACTLY 4 clear stages \u2014 "Introduction", "Lesson Development", "Class Activity / Practice", and "Conclusion" \u2014 whose durationMinutes sum EXACTLY to ${durationMinutes} minutes. Use 1 to 2 short plain action sentences each for teacherActivity and learnersActivity, and a brief method label (e.g., "Discussion", "Demonstration", "Group Work", "Q & A").
- assessment: 1 short sentence describing how you check understanding in class
- conclusion: 1 short sentence summarizing the main takeaway
- reflection: leave as empty string "" for the teacher to fill in after the lesson
- inclusiveStrategies: [] (leave empty unless essential; keep simple \u2014 max 1 brief line)
- differentiatedActivities: [] (keep empty for simplicity)
- remedialSuggestions: [] (keep empty for simplicity)
- enrichmentActivities: [] (keep empty for simplicity)
- homeworkQuestions: 2 short, clear practice questions
- homeworkInstructions: 1 short sentence (e.g., "Answer in your exercise book.")
- homeworkDue: "Next lesson"
${sourceDocBlock}${officialContext}
${contextBlock} ${notesBlock}`;
  }
  if (type === "weekly_forecast") {
    return `Generate a detailed, editable Zambian WEEKLY FORECAST in JSON derived from the approved Scheme of Work / curriculum context below.
School: ${profile.schoolName}, Teacher: ${profile.teacherName}, TS No: ${profile.tsNumber}.
Subject: ${subject}, Grade/Class: ${grade}, Framework: ${framework}, Term: ${activeTerm}, Week: ${weekNumber}, Year: ${profile.academicYear}.
Provide realistic Monday\u2013Friday dates for weekBeginning and weekEnding.
Topic focus: ${topic}. Sub-Topic focus: ${subTopic || topic}.
Also populate top-level summary fields: content (key knowledge/concepts for the week), suggestedActivities[] (3-5 progressive learner activities), assessmentMethods (formative/competency checks for the week).
Provide 5 rows with day strictly as "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY".
For each teaching day, provide progressive subTopic, specificOutcomes (from the Scheme / Official Curriculum Context), teachingLearningMaterials[], references[], tlTechniquesStrategies[], and teachingAndLearningAids[]. Leave recordsOfWork and remarks as "" for teacher sign-off.
${sourceDocBlock}${officialContext}
${contextBlock} ${notesBlock}`;
  }
  if (type === "assessment") {
    const requestedTypes = Array.isArray(payload.questionTypes) && payload.questionTypes.length > 0 ? payload.questionTypes : ["mcq", "structured"];
    const requestedCount = clampInt(payload.questionCount, 3, 40, 12);
    const difficulty = payload.difficulty || "mixed";
    const secAMarks = Math.max(5, Math.round(totalMarks * 0.4));
    const secBMarks = Math.max(5, totalMarks - secAMarks);
    const numSecB = Math.max(2, Math.round(secBMarks / 3));
    return `Generate a professional Zambian Assessment / Examination Paper with Marking Scheme and Outcome Alignment in JSON.
School: ${profile.schoolName}.
Exam Title: ${eczLevel} \u2014 ${subject} (${grade}).
Subject: ${subject}, Grade: ${grade}, Framework: ${framework}, Term: ${activeTerm}, Difficulty: ${difficulty.toUpperCase()}, Total Marks: ${totalMarks}, Duration: "${totalMarks >= 60 ? "1 hr 45 min" : "1 hr 30 min"}".
Topic Coverage: ${topic}${subTopic ? ` (${subTopic})` : ""}.
Requested Question Types: ${requestedTypes.join(", ")}.
Requested Total Flexible Question Items: ${requestedCount} (marks MUST sum accurately to ${totalMarks}).
Instructions: 4 standard candidate instructions.
Structure:
- sectionAMarks: ${secAMarks}. Generate concise Multiple Choice questions (up to 10 items) numbered sequentially with options A\u2013D, correctOption, explanation.
- sectionBMarks: ${secBMarks}. Generate ${numSecB} structured questions with prompt, answerGuide, explanation.
- flexibleItems: Generate EXACTLY ${requestedCount} items strictly covering the requested questionTypes (${requestedTypes.join(", ")}), difficulty (${difficulty}), and summing to ${totalMarks} marks. Each item MUST include: number, questionType (one of: mcq, true_false, fill_blank, short_answer, structured, practical, competency_based), marks, prompt, options (for mcq/true_false), linkedOutcome (exact official outcome/competency code & description this question assesses), answerGuide, and markingScheme.
${sourceDocBlock}${officialContext}
${contextBlock} ${notesBlock}`;
  }
  const toolPrompts = {
    lesson_notes: `Generate comprehensive, print-ready, grade-appropriate LESSON NOTES grounded in the selected lesson plan and curriculum outcomes.
- title: "LEARNER LESSON NOTES \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}${subTopic ? ` \u2014 ${subTopic}` : ""}"
- summary: Clear plain-language introduction explaining the topic and learning goal for this grade level.
- sections: 6 structured sections:
  1. "Key Definitions & Vocabulary" (clear grade-level definitions)
  2. "Topic Explanation & Core Steps" (thorough, easy-to-follow breakdown)
  3. "Practical Zambian Examples & Worked Solutions" (real ZMW, local market, school garden, or district contexts)
  4. "Visual Illustration / Chalkboard Diagram" (clear ASCII/text diagram or step-by-step labeled table layout teachers can draw on the board)
  5. "Classroom Activities & Exercises" (pair/group activity + practice exercises)
  6. "Answers & Quick Marking Guide" (complete answers for all exercises above)
- tableColumns: ["Key Term / Concept", "Clear Explanation", "Zambian Classroom Example"]
- tableRows: 5 to 6 concise reference rows.
${sourceDocBlock}`,
    activity_sheet: `Generate a print-ready LEARNER ACTIVITY SHEET (worksheet & marking guide).
- title: "LEARNER ACTIVITY SHEET \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}${subTopic ? ` \u2014 ${subTopic}` : ""}"
- summary: Instructions for individual or pair/group work.
- sections: 4 sections ("Part A: Warm-Up Recall Tasks", "Part B: Guided Practice Exercises", "Part C: Real-Life Application Challenge (Zambian Context)", "Teacher's Quick Marking Guide").
- tableColumns: ["Task No.", "Activity Prompt / Exercise", "Expected Learner Response", "Marks"]
- tableRows: 5 to 6 structured tasks.`,
    content_map: `Generate a Zambian CDC CURRICULUM CONTENT MAP.
- title: "TOPIC CONTENT MAP \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}${subTopic ? ` \u2014 ${subTopic}` : ""}"
- summary: Scope and conceptual depth aligned with the official curriculum context.
- sections: 4 sections ("Core Concepts & Knowledge", "Prerequisite Skills Needed", "Common Learner Misconceptions", "Cross-Cutting Issues & Values").
- tableColumns: ["Sub-Topic", "Key Concepts", "Vocabulary", "Suggested Teaching Aid", "Assessment Check"]
- tableRows: 4 to 5 rows.`,
    analysis_grid: `Generate an official 10-COLUMN SYLLABUS ANALYSIS GRID.
- title: "TEN-COLUMN SYLLABUS ANALYSIS GRID \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}"
- summary: Breakdown across all ten pedagogical columns.
- sections: 2 brief sections ("Unit Competence Focus", "Recommended Local Resources & References").
- tableColumns (EXACTLY 10): ["Unit / Code", "Topic", "Sub-Topic", "Specific Outcomes", "Knowledge", "Skills", "Values", "T/L Methods", "Assessment", "References"]
- tableRows: 4 to 5 complete rows of exactly 10 cells each.`,
    sba: `Generate an ECZ SCHOOL BASED ASSESSMENT (SBA) TASK & SCORE SHEET.
- title: "SCHOOL BASED ASSESSMENT (SBA) SCORE SHEET \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}${subTopic ? ` \u2014 ${subTopic}` : ""}"
- summary: Practical/project competence task instructions.
- sections: 3 sections ("SBA Task Brief for Learners", "Materials & Preparation", "Teacher Moderation & Evidence Notes").
- tableColumns: ["Task / Criterion", "Specific Competence Assessed", "Observables / Rubric", "Max Score", "Score Achieved / Remarks"]
- tableRows: 5 to 6 rows summing to ${totalMarks} marks.`,
    records_of_work: `Generate a RECORDS OF WORK LOGBOOK template for HOD & Head Teacher inspection.
- title: "RECORDS OF WORK \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${activeTerm} ${profile.academicYear} \xB7 ${topic}"
- summary: Record of actual work covered vs planned syllabus targets.
- sections: 2 sections ("Term Coverage Summary", "Remedial & Catch-Up Plan").
- tableColumns: ["Week / Dates", "Topic & Sub-Topic Covered", "Work Actually Taught", "Learner Challenges / Gaps", "Remedial Action Taken", "Teacher / HOD Sign"]
- tableRows: 5 weekly log rows.`,
    teaching_resources: `Generate a practical TEACHING AND LEARNING RESOURCES PACK for Zambian classrooms.
- title: "TEACHING & LEARNING RESOURCES \u2014 ${subject.toUpperCase()}"
- subtitle: "${grade} \xB7 ${topic}${subTopic ? ` \u2014 ${subTopic}` : ""}"
- summary: Ready-to-prepare visual aids, chalkboard layouts, improvised local materials, and learner manipulation kits grounded strictly in the curriculum context.
- sections: 4 sections ("Chalkboard & Chart Layouts", "Low-Cost Local / Improvised Aids", "Learner Manipulatives & Realia", "Display & Safety Notes").
- tableColumns: ["Resource / Aid", "Purpose & Outcome Linked", "Local Materials Needed", "How to Prepare", "How Learners Use It"]
- tableRows: 5 to 6 concrete resource rows.`
  };
  return `${toolPrompts[type] ?? toolPrompts.lesson_notes}
School: ${profile.schoolName}, Teacher: ${profile.teacherName}, Subject: ${subject}, Grade: ${grade}, Framework: ${framework}, Term: ${activeTerm}, Year: ${profile.academicYear}.
Topic: ${topic}. Sub-Topic: ${subTopic || topic}. ${specificOutcome ? `Focus Outcome: ${specificOutcome}.` : ""}
${officialContext}
${contextBlock} ${notesBlock}
Ensure every row in tableRows has the exact same length as tableColumns.`;
}
function handleGeminiError(res, err) {
  console.error("Gemini API error:", err);
  const raw = err instanceof Error ? err.message : "Failed to generate curriculum document.";
  const low = raw.toLowerCase();
  if (low.includes("503") || low.includes("unavailable") || low.includes("overloaded")) {
    res.status(503).json({
      error: "The AI generation service is temporarily overloaded (HTTP 503). We automatically retried 3 times. Please wait a few seconds and try again.",
      code: "AI_UNAVAILABLE_503",
      retryable: true
    });
    return;
  }
  if (low.includes("429") || low.includes("resource_exhausted")) {
    res.status(429).json({
      error: "AI rate limit reached (HTTP 429). Please pause briefly and try generating again.",
      code: "AI_RATE_LIMIT",
      retryable: true
    });
    return;
  }
  if (low.includes("403") || low.includes("permission_denied")) {
    res.status(403).json({
      error: "AI API key lacks permission for this model. Verify your GEMINI_API_KEY in Settings > Secrets.",
      code: "AI_PERMISSION_DENIED"
    });
    return;
  }
  if (low.includes("api_key_invalid") || low.includes("invalid api key")) {
    res.status(400).json({
      error: "The configured GEMINI_API_KEY is invalid. Check your key in Settings > Secrets.",
      code: "AI_KEY_INVALID"
    });
    return;
  }
  res.status(500).json({ error: raw, code: "AI_ERROR" });
}
function readCachedCdcCatalog() {
  const liveCachedPath = path6.join(CDC_CACHE_DIR, "catalog.json");
  if (fs5.existsSync(liveCachedPath)) {
    return JSON.parse(fs5.readFileSync(liveCachedPath, "utf-8"));
  }
  if (fs5.existsSync(STATIC_CATALOG_PATH)) {
    return JSON.parse(fs5.readFileSync(STATIC_CATALOG_PATH, "utf-8"));
  }
  return [];
}
async function fetchCdcPdfBuffer(id, resourceKind) {
  fs5.mkdirSync(CDC_CACHE_DIR, { recursive: true });
  const cacheFile = path6.join(CDC_CACHE_DIR, `${resourceKind}-${id}.bin`);
  const metaFile = path6.join(CDC_CACHE_DIR, `${resourceKind}-${id}.meta.json`);
  if (fs5.existsSync(cacheFile) && fs5.existsSync(metaFile)) {
    const meta = JSON.parse(fs5.readFileSync(metaFile, "utf-8"));
    return {
      buffer: fs5.readFileSync(cacheFile),
      filename: meta.filename,
      contentType: meta.contentType
    };
  }
  const remoteUrl = `${CDC_BASE_URL}/${resourceKind}.php?id=${id}&download=1`;
  const res = await fetch(remoteUrl, { signal: AbortSignal.timeout(45e3) });
  if (!res.ok) {
    throw new Error(`CDC Digital Library returned HTTP ${res.status} for document #${id}.`);
  }
  const contentType = res.headers.get("content-type") || "application/pdf";
  const disp = res.headers.get("content-disposition") || "";
  const nameMatch = disp.match(/filename="?([^";\n]+)"?/i);
  let filename = nameMatch ? decodeURIComponent(nameMatch[1]) : `cdc-syllabus-${id}.pdf`;
  filename = filename.replace(/[^a-zA-Z0-9._ -]/g, "_");
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 100) {
    throw new Error("CDC Digital Library returned an empty file.");
  }
  fs5.writeFileSync(cacheFile, buffer);
  fs5.writeFileSync(metaFile, JSON.stringify({ filename, contentType }));
  return { buffer, filename, contentType };
}
async function requireAuth(req, res, next) {
  const caller = await verifyAppCaller(req);
  if (!caller) {
    const legacyAdmin = validateAdminToken(req.headers.authorization);
    if (legacyAdmin) {
      req.caller = {
        uid: "admin-passcode-session",
        email: INITIAL_ADMIN_EMAIL,
        emailVerified: true,
        isAdmin: true
      };
      next();
      return;
    }
    res.status(401).json({
      error: "Authentication required. Please sign in to continue."
    });
    return;
  }
  req.caller = caller;
  next();
}
async function requireAdmin2(req, res, next) {
  const session = validateAdminToken(req.headers.authorization);
  if (session) {
    next();
    return;
  }
  const caller = await verifyAppCaller(req);
  if (caller?.isAdmin) {
    next();
    return;
  }
  res.status(401).json({
    error: "Administrator authentication required. Please sign in with an authorised admin account."
  });
}
async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(
    express.json({
      limit: "2mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      }
    })
  );
  const resolveFrontendDir = () => {
    const candidates = [
      path6.resolve(__dirname, "web"),
      path6.resolve(__dirname, "dist"),
      path6.resolve(__dirname, "cpanel-deploy", "web"),
      path6.resolve(__dirname, "cpanel-deploy", "dist")
    ];
    return candidates.find(
      (candidate) => fs5.existsSync(path6.join(candidate, "index.html"))
    );
  };
  app.get("/api/health", (_req, res) => {
    const aiConfigured = Boolean(getAiClient());
    const distFound = Boolean(resolveFrontendDir());
    const dbError = appDb.getInitError();
    res.json({
      ok: true,
      model: MODEL_NAME,
      aiConfigured,
      distFound,
      dbMode: appDb.getMode(),
      dbReady: appDb.isReady(),
      ...dbError ? { dbNotice: "MySQL unavailable, using local JSON fallback." } : {},
      curriculumStats: curriculumDb.getStats()
    });
  });
  await appDb.init();
  registerAppRoutes(app);
  app.get("/api/curriculum/stats", (_req, res) => {
    res.json(curriculumDb.getStats());
  });
  app.get("/api/curriculum/frameworks", (_req, res) => {
    res.json({ items: curriculumDb.getFrameworks() });
  });
  app.get("/api/curriculum/grades", (req, res) => {
    const fw = req.query.framework;
    const validFw = fw && ALLOWED_FRAMEWORKS.includes(fw) ? fw : void 0;
    res.json({ items: curriculumDb.getGrades(validFw) });
  });
  app.get("/api/curriculum/subjects", (req, res) => {
    const fw = req.query.framework;
    const validFw = fw && ALLOWED_FRAMEWORKS.includes(fw) ? fw : void 0;
    const grade = clampStr(req.query.grade, 80, "");
    res.json({ items: curriculumDb.getSubjects(validFw, grade || void 0) });
  });
  app.get("/api/curriculum/topics", (req, res) => {
    const fw = req.query.framework;
    const validFw = fw && ALLOWED_FRAMEWORKS.includes(fw) ? fw : void 0;
    const grade = clampStr(req.query.grade, 80, "");
    const subject = clampStr(req.query.subject, 100, "");
    const q = clampStr(req.query.q, 120, "");
    if (!grade || !subject) {
      res.json({ items: [] });
      return;
    }
    const items = curriculumDb.getTopics({
      framework: validFw,
      grade,
      subject,
      q,
      includeFallbackLevel: req.query.strict !== "1"
    });
    res.json({ items, total: items.length });
  });
  app.get("/api/curriculum/subtopics", (req, res) => {
    const rawIds = clampStr(req.query.topicIds, 1e3, "");
    const topicIds = rawIds ? rawIds.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const q = clampStr(req.query.q, 120, "");
    const fwRaw = clampStr(req.query.framework, 16, "");
    const framework = ALLOWED_FRAMEWORKS.includes(fwRaw) ? fwRaw : void 0;
    if (topicIds.length === 0) {
      res.json({ items: [] });
      return;
    }
    res.json({ items: curriculumDb.getSubtopics({ topicIds, q, framework }) });
  });
  app.get("/api/curriculum/outcomes", (req, res) => {
    const rawTopicIds = clampStr(req.query.topicIds, 1e3, "");
    const rawSubIds = clampStr(req.query.subtopicIds, 1500, "");
    const topicIds = rawTopicIds ? rawTopicIds.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const subtopicIds = rawSubIds ? rawSubIds.split(",").map((s) => s.trim()).filter(Boolean) : [];
    const q = clampStr(req.query.q, 120, "");
    const fwRaw = clampStr(req.query.framework, 16, "");
    const framework = ALLOWED_FRAMEWORKS.includes(fwRaw) ? fwRaw : void 0;
    if (topicIds.length === 0 && subtopicIds.length === 0) {
      res.json({ items: [] });
      return;
    }
    res.json({ items: curriculumDb.getOutcomes({ topicIds, subtopicIds, q, framework }) });
  });
  app.get("/api/curriculum/context", (req, res) => {
    const fw = req.query.framework || "CBC";
    const validFw = ALLOWED_FRAMEWORKS.includes(fw) ? fw : "CBC";
    const grade = clampStr(req.query.grade, 80, "");
    const subject = clampStr(req.query.subject, 100, "");
    const topicIds = clampStr(req.query.topicIds, 1e3, "").split(",").map((s) => s.trim()).filter(Boolean);
    const subtopicIds = clampStr(req.query.subtopicIds, 1500, "").split(",").map((s) => s.trim()).filter(Boolean);
    const outcomeIds = clampStr(req.query.outcomeIds, 1500, "").split(",").map((s) => s.trim()).filter(Boolean);
    res.json({
      context: curriculumDb.getCurriculumContext({
        framework: validFw,
        grade,
        subject,
        topicIds: topicIds.length ? topicIds : void 0,
        subtopicIds: subtopicIds.length ? subtopicIds : void 0,
        outcomeIds: outcomeIds.length ? outcomeIds : void 0
      })
    });
  });
  app.get("/api/admin/auth/status", async (req, res) => {
    const status = getAdminAuthStatus();
    const session = validateAdminToken(req.headers.authorization);
    const caller = await verifyAppCaller(req);
    res.json({
      ...status,
      authenticated: Boolean(session || caller?.isAdmin),
      firebaseAdmin: Boolean(caller?.isAdmin)
    });
  });
  app.post("/api/admin/auth/claim", (req, res) => {
    try {
      const passcode = clampStr(req.body?.passcode, 128, "");
      const session = claimAdminPasscode(passcode);
      res.status(201).json({ token: session.token, role: "admin" });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to initialize admin passcode."
      });
    }
  });
  app.post("/api/admin/auth/login", (req, res) => {
    const passcode = clampStr(req.body?.passcode, 128, "");
    const session = verifyAdminLogin(passcode);
    if (!session) {
      res.status(401).json({ error: "Invalid administrator passcode." });
      return;
    }
    res.json({ token: session.token, role: "admin" });
  });
  app.post("/api/admin/auth/logout", (req, res) => {
    revokeAdminToken(req.headers.authorization);
    res.json({ ok: true });
  });
  app.get("/api/admin/curriculum/documents", requireAdmin2, (_req, res) => {
    res.json({
      documents: curriculumDb.listDocuments(),
      stats: curriculumDb.getStats()
    });
  });
  app.get("/api/admin/curriculum/records", requireAdmin2, (req, res) => {
    const statusParam = clampStr(req.query.status, 20, "all");
    const fwParam = clampStr(req.query.framework, 10, "");
    const framework = ALLOWED_FRAMEWORKS.includes(fwParam) ? fwParam : void 0;
    const grade = clampStr(req.query.grade, 80, "") || void 0;
    const subject = clampStr(req.query.subject, 100, "") || void 0;
    const sourceDocumentId = clampStr(req.query.sourceDocumentId, 100, "") || void 0;
    const q = clampStr(req.query.q, 120, "") || void 0;
    res.json({
      records: curriculumDb.listRecords({
        status: statusParam,
        framework,
        grade,
        subject,
        sourceDocumentId,
        q
      })
    });
  });
  app.post(
    "/api/admin/curriculum/upload",
    requireAdmin2,
    (req, res, next) => {
      upload.single("file")(req, res, (err) => {
        if (err) {
          res.status(400).json({
            error: err instanceof Error ? err.message : "File upload validation failed."
          });
          return;
        }
        next();
      });
    },
    async (req, res) => {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: "Please select a PDF, DOCX, or XLSX file to upload." });
        return;
      }
      const ext = path6.extname(file.originalname || "").toLowerCase();
      if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
        res.status(400).json({ error: "Unsupported file extension." });
        return;
      }
      const safeOriginal = path6.basename(file.originalname).replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 140);
      const storedFilename = `${crypto6.randomUUID()}${ext}`;
      const resolvedTarget = path6.resolve(UPLOAD_DIR, storedFilename);
      const resolvedBase = path6.resolve(UPLOAD_DIR) + path6.sep;
      if (!resolvedTarget.startsWith(resolvedBase)) {
        res.status(400).json({ error: "Invalid upload destination path." });
        return;
      }
      fs5.mkdirSync(UPLOAD_DIR, { recursive: true });
      fs5.writeFileSync(resolvedTarget, file.buffer);
      const fwRaw = clampStr(req.body?.frameworkHint, 10, "");
      const frameworkHint = ALLOWED_FRAMEWORKS.includes(fwRaw) ? fwRaw : void 0;
      const gradeHint = clampStr(req.body?.gradeHint, 80, "") || void 0;
      const subjectHint = clampStr(req.body?.subjectHint, 100, "") || void 0;
      const docId = `doc-${crypto6.randomBytes(6).toString("hex")}`;
      const ai = getAiClient();
      const extraction = await extractCurriculumFromUpload({
        buffer: file.buffer,
        originalFilename: safeOriginal,
        mimeType: file.mimetype,
        frameworkHint,
        gradeHint,
        subjectHint,
        ai,
        modelName: MODEL_NAME,
        withRetry
      });
      const { records: createdDrafts, duplicateCount } = extraction.records.length > 0 ? curriculumDb.addDraftRecords(extraction.records, docId) : { records: [], duplicateCount: 0 };
      const docMeta = {
        id: docId,
        originalFilename: safeOriginal,
        storedFilename,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        frameworkHint,
        gradeHint,
        subjectHint,
        extractionMethod: extraction.extractionMethod,
        extractionStatus: extraction.extractionStatus,
        extractionNotes: extraction.extractionNotes,
        extractedCount: createdDrafts.length,
        duplicateCount,
        status: "pending_review",
        uploadedAt: (/* @__PURE__ */ new Date()).toISOString(),
        uploadedBy: "admin"
      };
      curriculumDb.addDocument(docMeta);
      res.status(201).json({
        document: docMeta,
        drafts: createdDrafts,
        duplicateCount,
        stats: curriculumDb.getStats()
      });
    }
  );
  app.post("/api/admin/curriculum/records", requireAdmin2, (req, res) => {
    const body = req.body;
    const fw = body.framework && ALLOWED_FRAMEWORKS.includes(body.framework) ? body.framework : "CBC";
    const grade = clampStr(body.grade, 80, "");
    const subject = clampStr(body.subject, 100, "");
    const topic = clampStr(body.topic, 180, "");
    if (!grade || !subject || !topic) {
      res.status(400).json({ error: "Grade, subject, and topic are required." });
      return;
    }
    const topicCode = clampStr(body.topicCode, 40, "");
    const sourceReference = clampStr(
      body.sourceReference,
      200,
      `Admin Entry \u2014 ${fw} ${grade} ${subject}`
    );
    const { records, duplicateCount } = curriculumDb.addDraftRecords(
      [
        {
          framework: fw,
          grade,
          subject,
          term: body.term && ALLOWED_TERMS.includes(body.term) ? body.term : void 0,
          topicCode,
          topic,
          subtopics: Array.isArray(body.subtopics) ? body.subtopics.map((s) => ({
            code: clampStr(s.code, 40, ""),
            title: clampStr(s.title, 180, topic),
            outcomes: Array.isArray(s.outcomes) ? s.outcomes.filter((o) => clampStr(o.description, 400, "").length > 0).map((o) => ({
              code: clampStr(o.code, 40, ""),
              description: clampStr(o.description, 400, ""),
              contentAreas: Array.isArray(o.contentAreas) ? o.contentAreas.map((c) => clampStr(c, 200)) : [],
              skillsValues: Array.isArray(o.skillsValues) ? o.skillsValues.map((c) => clampStr(c, 120)) : [],
              suggestedActivities: Array.isArray(o.suggestedActivities) ? o.suggestedActivities.map((c) => clampStr(c, 240)) : [],
              assessmentGuidelines: Array.isArray(o.assessmentGuidelines) ? o.assessmentGuidelines.map((c) => clampStr(c, 240)) : []
            })) : []
          })) : [],
          competences: Array.isArray(body.competences) ? body.competences.map((c) => clampStr(c, 100)) : [],
          values: Array.isArray(body.values) ? body.values.map((c) => clampStr(c, 100)) : [],
          recommendedAids: Array.isArray(body.recommendedAids) ? body.recommendedAids.map((c) => clampStr(c, 120)) : [],
          sourceReference
        }
      ],
      "manual-admin-entry"
    );
    const created = records[0];
    if (body.publishImmediately && created && !created.duplicateOfId) {
      curriculumDb.approveRecord(created.id);
      created.status = "published";
    }
    res.status(201).json({
      record: created,
      duplicateCount,
      stats: curriculumDb.getStats()
    });
  });
  app.patch("/api/admin/curriculum/records/:id", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const body = req.body;
    const updated = curriculumDb.updateRecord(id, {
      framework: typeof body.framework === "string" && ALLOWED_FRAMEWORKS.includes(body.framework) ? body.framework : void 0,
      grade: typeof body.grade === "string" ? clampStr(body.grade, 80) : void 0,
      subject: typeof body.subject === "string" ? clampStr(body.subject, 100) : void 0,
      topicCode: typeof body.topicCode === "string" ? clampStr(body.topicCode, 40) : void 0,
      topic: typeof body.topic === "string" ? clampStr(body.topic, 180) : void 0,
      sourceReference: typeof body.sourceReference === "string" ? clampStr(body.sourceReference, 200) : void 0,
      subtopics: Array.isArray(body.subtopics) ? body.subtopics : void 0,
      competences: Array.isArray(body.competences) ? body.competences.map((c) => clampStr(c, 100)) : void 0,
      values: Array.isArray(body.values) ? body.values.map((c) => clampStr(c, 100)) : void 0,
      recommendedAids: Array.isArray(body.recommendedAids) ? body.recommendedAids.map((c) => clampStr(c, 120)) : void 0
    });
    if (!updated) {
      res.status(404).json({ error: "Curriculum record not found." });
      return;
    }
    res.json({ record: updated, stats: curriculumDb.getStats() });
  });
  app.post("/api/admin/curriculum/records/:id/approve", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const approved = curriculumDb.approveRecord(id);
    if (!approved) {
      res.status(404).json({ error: "Curriculum record not found." });
      return;
    }
    res.json({ record: approved, stats: curriculumDb.getStats() });
  });
  app.post("/api/admin/curriculum/documents/:id/publish", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const includeDuplicates = Boolean(req.body?.includeDuplicates);
    const result = curriculumDb.bulkPublishDocument(id, includeDuplicates);
    res.json({ ...result, stats: curriculumDb.getStats() });
  });
  app.delete("/api/admin/curriculum/records/:id", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const removed = curriculumDb.deleteRecord(id);
    if (!removed) {
      res.status(404).json({ error: "Curriculum record not found." });
      return;
    }
    res.json({ ok: true, stats: curriculumDb.getStats() });
  });
  app.post("/api/admin/curriculum/records/:id/toggle-active", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const isActive = Boolean(req.body?.isActive);
    const updated = curriculumDb.toggleRecordActive(id, isActive);
    if (!updated) {
      res.status(404).json({ error: "Curriculum record not found." });
      return;
    }
    res.json({ record: updated, stats: curriculumDb.getStats() });
  });
  app.post("/api/admin/curriculum/records/:id/subtopics", requireAdmin2, (req, res) => {
    const id = clampStr(req.params.id, 100, "");
    const title = clampStr(req.body?.title, 220, "");
    if (!title) {
      res.status(400).json({ error: "Subtopic title is required." });
      return;
    }
    const updated = curriculumDb.addSubtopic(id, {
      code: typeof req.body?.code === "string" ? clampStr(req.body.code, 40) : void 0,
      title,
      outcomeDescription: typeof req.body?.outcomeDescription === "string" ? clampStr(req.body.outcomeDescription, 400) : void 0,
      contentAreas: Array.isArray(req.body?.contentAreas) ? req.body.contentAreas.map((s) => clampStr(s, 200)).filter(Boolean) : void 0,
      skillsValues: Array.isArray(req.body?.skillsValues) ? req.body.skillsValues.map((s) => clampStr(s, 100)).filter(Boolean) : void 0,
      suggestedActivities: Array.isArray(req.body?.suggestedActivities) ? req.body.suggestedActivities.map((s) => clampStr(s, 250)).filter(Boolean) : void 0,
      assessmentGuidelines: Array.isArray(req.body?.assessmentGuidelines) ? req.body.assessmentGuidelines.map((s) => clampStr(s, 250)).filter(Boolean) : void 0
    });
    if (!updated) {
      res.status(404).json({ error: "Curriculum record not found." });
      return;
    }
    res.status(201).json({ record: updated, stats: curriculumDb.getStats() });
  });
  app.get("/api/admin/curriculum/history", requireAdmin2, (req, res) => {
    const limit = clampInt(req.query.limit, 10, 300, 100);
    res.json({ items: curriculumDb.getHistory(limit) });
  });
  app.get("/api/admin/curriculum/completeness", requireAdmin2, (_req, res) => {
    res.json({ items: curriculumDb.getCompletenessReport() });
  });
  app.get("/api/admin/curriculum/versions", requireAdmin2, (_req, res) => {
    res.json(curriculumDb.getVersionSummary());
  });
  app.use("/api/planning", requireAdmin2);
  app.get("/api/planning/profile", (_req, res) => {
    res.json({ profile: planningDb.getProfile() });
  });
  app.put("/api/planning/profile", (req, res) => {
    const body = req.body ?? {};
    const saved = planningDb.saveProfile({
      teacherName: typeof body.teacherName === "string" ? clampStr(body.teacherName, 100) : void 0,
      tsNumber: typeof body.tsNumber === "string" ? clampStr(body.tsNumber, 50) : void 0,
      employeeNumber: typeof body.employeeNumber === "string" ? clampStr(body.employeeNumber, 50) : void 0,
      jobTitle: typeof body.jobTitle === "string" ? clampStr(body.jobTitle, 80) : void 0,
      schoolName: typeof body.schoolName === "string" ? clampStr(body.schoolName, 140) : void 0,
      district: typeof body.district === "string" ? clampStr(body.district, 80) : void 0,
      province: typeof body.province === "string" ? clampStr(body.province, 80) : void 0,
      department: typeof body.department === "string" ? clampStr(body.department, 100) : void 0,
      defaultBoys: body.defaultBoys !== void 0 ? clampInt(body.defaultBoys, 0, 150, 25) : void 0,
      defaultGirls: body.defaultGirls !== void 0 ? clampInt(body.defaultGirls, 0, 150, 25) : void 0,
      academicYear: typeof body.academicYear === "string" ? clampStr(body.academicYear, 12) : void 0,
      currentTerm: typeof body.currentTerm === "string" && ALLOWED_TERMS.includes(body.currentTerm) ? body.currentTerm : void 0,
      schoolLogoDataUrl: body.schoolLogoDataUrl === "" ? "" : typeof body.schoolLogoDataUrl === "string" ? sanitizeLogoDataUrl(body.schoolLogoDataUrl) : void 0,
      showSchoolLogo: typeof body.showSchoolLogo === "boolean" ? body.showSchoolLogo : void 0
    });
    res.json({ profile: saved });
  });
  app.get("/api/planning/summary", (_req, res) => {
    res.json(planningDb.getProgressionSummary());
  });
  app.get("/api/planning/records", (req, res) => {
    const typeParam = clampStr(req.query.type, 40, "");
    const type = ALLOWED_DOC_TYPES.includes(typeParam) ? typeParam : void 0;
    const fwParam = clampStr(req.query.framework, 10, "");
    const framework = ALLOWED_FRAMEWORKS.includes(fwParam) ? fwParam : void 0;
    const items = planningDb.listRecords({
      type,
      schemeId: clampStr(req.query.schemeId, 100, "") || void 0,
      forecastId: clampStr(req.query.forecastId, 100, "") || void 0,
      grade: clampStr(req.query.grade, 80, "") || void 0,
      subject: clampStr(req.query.subject, 100, "") || void 0,
      framework,
      q: clampStr(req.query.q, 120, "") || void 0
    });
    res.json({ items, total: items.length });
  });
  app.get("/api/planning/records/:id", (req, res) => {
    const rec = planningDb.getRecord(clampStr(req.params.id, 100, ""));
    if (!rec) {
      res.status(404).json({ error: "Teaching record not found." });
      return;
    }
    res.json({ record: rec });
  });
  app.post("/api/planning/records", (req, res) => {
    const body = req.body ?? {};
    const type = body.type;
    const framework = body.framework;
    if (!type || !ALLOWED_DOC_TYPES.includes(type)) {
      res.status(400).json({ error: "Valid document type is required." });
      return;
    }
    if (!framework || !ALLOWED_FRAMEWORKS.includes(framework)) {
      res.status(400).json({ error: "Valid framework (CBC or OBC) is required." });
      return;
    }
    if (!body.content || typeof body.content !== "object") {
      res.status(400).json({ error: "Document content is required." });
      return;
    }
    const saved = planningDb.createRecord({
      id: typeof body.id === "string" ? clampStr(body.id, 120) : void 0,
      type,
      title: typeof body.title === "string" ? clampStr(body.title, 220) : void 0,
      subject: clampStr(body.subject, 100, "General"),
      grade: clampStr(body.grade, 80, "Grade 5"),
      framework,
      content: body.content,
      schemeId: typeof body.schemeId === "string" ? clampStr(body.schemeId, 120) : void 0,
      weekNumber: body.weekNumber !== void 0 ? clampInt(body.weekNumber, 1, 20, 1) : void 0,
      forecastId: typeof body.forecastId === "string" ? clampStr(body.forecastId, 120) : void 0,
      dayOfWeek: typeof body.dayOfWeek === "string" ? clampStr(body.dayOfWeek, 20) : void 0,
      lessonPlanId: typeof body.lessonPlanId === "string" ? clampStr(body.lessonPlanId, 120) : void 0,
      sourceTopicIds: Array.isArray(body.sourceTopicIds) ? body.sourceTopicIds.slice(0, 30).map((s) => clampStr(s, 100)).filter(Boolean) : void 0,
      sourceOutcomeIds: Array.isArray(body.sourceOutcomeIds) ? body.sourceOutcomeIds.slice(0, 60).map((s) => clampStr(s, 140)).filter(Boolean) : void 0
    });
    res.status(201).json({ record: saved });
  });
  app.put("/api/planning/records/:id", (req, res) => {
    const id = clampStr(req.params.id, 120, "");
    const body = req.body ?? {};
    const result = planningDb.updateRecord(id, {
      title: typeof body.title === "string" ? clampStr(body.title, 220) : void 0,
      subject: typeof body.subject === "string" ? clampStr(body.subject, 100) : void 0,
      grade: typeof body.grade === "string" ? clampStr(body.grade, 80) : void 0,
      framework: typeof body.framework === "string" && ALLOWED_FRAMEWORKS.includes(body.framework) ? body.framework : void 0,
      content: body.content && typeof body.content === "object" ? body.content : void 0
    });
    if (!result) {
      res.status(404).json({ error: "Teaching record not found." });
      return;
    }
    res.json(result);
  });
  app.post("/api/planning/records/:id/ack-sync", (req, res) => {
    const updated = planningDb.acknowledgeSync(clampStr(req.params.id, 120, ""));
    if (!updated) {
      res.status(404).json({ error: "Teaching record not found." });
      return;
    }
    res.json({ record: updated });
  });
  app.delete("/api/planning/records/:id", (req, res) => {
    const ok = planningDb.deleteRecord(clampStr(req.params.id, 120, ""));
    if (!ok) {
      res.status(404).json({ error: "Teaching record not found." });
      return;
    }
    res.json({ ok: true });
  });
  app.get("/api/planning/notifications", (_req, res) => {
    res.json({ items: planningDb.listNotifications() });
  });
  app.post("/api/planning/notifications/:id/dismiss", (req, res) => {
    const ok = planningDb.dismissNotification(clampStr(req.params.id, 100, ""));
    res.json({ ok });
  });
  app.get("/api/planning/work-logs", (req, res) => {
    const statusParam = clampStr(req.query.status, 30, "");
    const validStatuses = [
      "planned",
      "completed",
      "partial",
      "not_completed"
    ];
    const items = planningDb.listWorkLogs({
      schemeId: clampStr(req.query.schemeId, 120, "") || void 0,
      grade: clampStr(req.query.grade, 80, "") || void 0,
      subject: clampStr(req.query.subject, 100, "") || void 0,
      status: statusParam && validStatuses.includes(statusParam) ? statusParam : void 0
    });
    const total = items.length;
    const completed = items.filter((i) => i.status === "completed").length;
    const partial = items.filter((i) => i.status === "partial").length;
    const notCompleted = items.filter((i) => i.status === "not_completed").length;
    const planned = items.filter((i) => i.status === "planned").length;
    const completionPct = total > 0 ? Math.round((completed + partial * 0.5) / total * 100) : 0;
    res.json({
      items,
      stats: { total, completed, partial, notCompleted, planned, completionPct }
    });
  });
  app.post("/api/planning/work-logs/sync-scheme", (req, res) => {
    const schemeId = clampStr(req.body?.schemeId, 120, "");
    if (!schemeId) {
      res.status(400).json({ error: "Valid schemeId is required." });
      return;
    }
    try {
      const result = planningDb.syncWorkLogsFromScheme(schemeId);
      res.json(result);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : "Unable to sync work logs from scheme."
      });
    }
  });
  app.post("/api/planning/work-logs", (req, res) => {
    const body = req.body ?? {};
    const fw = body.framework;
    const entry = planningDb.createWorkLogEntry({
      schemeId: typeof body.schemeId === "string" ? clampStr(body.schemeId, 120) : void 0,
      forecastId: typeof body.forecastId === "string" ? clampStr(body.forecastId, 120) : void 0,
      framework: ALLOWED_FRAMEWORKS.includes(fw) ? fw : "CBC",
      grade: clampStr(body.grade, 80, "Grade 5"),
      subject: clampStr(body.subject, 100, "Mathematics"),
      term: clampStr(body.term, 20, "Term 1"),
      academicYear: clampStr(body.academicYear, 12, "2026"),
      weekNumber: clampInt(body.weekNumber, 1, 20, 1),
      plannedDate: clampStr(body.plannedDate, 60, ""),
      topic: clampStr(body.topic, 240, ""),
      subTopic: clampStr(body.subTopic, 240, ""),
      specificOutcome: clampStr(body.specificOutcome, 400, ""),
      status: body.status === "completed" || body.status === "partial" || body.status === "not_completed" ? body.status : "planned",
      dateTaught: clampStr(body.dateTaught, 30, ""),
      challengesEncountered: clampStr(body.challengesEncountered, 500, ""),
      remedialActivities: clampStr(body.remedialActivities, 500, ""),
      teacherRemarks: clampStr(body.teacherRemarks, 500, "")
    });
    res.status(201).json({ entry });
  });
  app.patch("/api/planning/work-logs/:id", (req, res) => {
    const id = clampStr(req.params.id, 120, "");
    const body = req.body ?? {};
    const updated = planningDb.updateWorkLogEntry(id, {
      status: body.status === "planned" || body.status === "completed" || body.status === "partial" || body.status === "not_completed" ? body.status : void 0,
      dateTaught: typeof body.dateTaught === "string" ? clampStr(body.dateTaught, 30) : void 0,
      challengesEncountered: typeof body.challengesEncountered === "string" ? clampStr(body.challengesEncountered, 500) : void 0,
      remedialActivities: typeof body.remedialActivities === "string" ? clampStr(body.remedialActivities, 500) : void 0,
      teacherRemarks: typeof body.teacherRemarks === "string" ? clampStr(body.teacherRemarks, 500) : void 0,
      topic: typeof body.topic === "string" ? clampStr(body.topic, 240) : void 0,
      subTopic: typeof body.subTopic === "string" ? clampStr(body.subTopic, 240) : void 0
    });
    if (!updated) {
      res.status(404).json({ error: "Record of Work entry not found." });
      return;
    }
    res.json({ entry: updated });
  });
  app.delete("/api/planning/work-logs/:id", (req, res) => {
    const ok = planningDb.deleteWorkLogEntry(clampStr(req.params.id, 120, ""));
    if (!ok) {
      res.status(404).json({ error: "Entry not found." });
      return;
    }
    res.json({ ok: true });
  });
  const handleDirectPlanPost = (forcedType) => (req, res) => {
    const body = req.body ?? {};
    const framework = body.framework === "OBC" ? "OBC" : "CBC";
    if (!body.content || typeof body.content !== "object") {
      res.status(400).json({ error: "Document content object is required." });
      return;
    }
    const saved = planningDb.createRecord({
      id: typeof body.id === "string" ? clampStr(body.id, 120) : void 0,
      type: forcedType,
      title: typeof body.title === "string" ? clampStr(body.title, 220) : void 0,
      subject: clampStr(body.subject, 100, "General"),
      grade: clampStr(body.grade, 80, "Grade 5"),
      framework,
      content: body.content,
      schemeId: typeof body.schemeId === "string" ? clampStr(body.schemeId, 120) : void 0,
      weekNumber: body.weekNumber !== void 0 ? clampInt(body.weekNumber, 1, 20, 1) : void 0,
      forecastId: typeof body.forecastId === "string" ? clampStr(body.forecastId, 120) : void 0,
      dayOfWeek: typeof body.dayOfWeek === "string" ? clampStr(body.dayOfWeek, 20) : void 0,
      lessonPlanId: typeof body.lessonPlanId === "string" ? clampStr(body.lessonPlanId, 120) : void 0,
      sourceTopicIds: Array.isArray(body.sourceTopicIds) ? body.sourceTopicIds.slice(0, 30).map((s) => clampStr(s, 100)).filter(Boolean) : void 0,
      sourceOutcomeIds: Array.isArray(body.sourceOutcomeIds) ? body.sourceOutcomeIds.slice(0, 60).map((s) => clampStr(s, 140)).filter(Boolean) : void 0
    });
    res.status(201).json({ record: saved });
  };
  app.post("/api/planning/schemes", handleDirectPlanPost("scheme"));
  app.post("/api/planning/forecasts", handleDirectPlanPost("weekly_forecast"));
  app.post("/api/planning/lesson-plans", handleDirectPlanPost("lesson_plan"));
  app.post("/api/planning/lesson-notes", handleDirectPlanPost("lesson_notes"));
  app.post("/api/planning/assessments", handleDirectPlanPost("assessment"));
  app.get("/api/cdc/catalog", (_req, res) => {
    try {
      const items = readCachedCdcCatalog();
      res.json({
        items,
        total: items.length,
        source: "local-catalog"
      });
    } catch (err) {
      console.error("CDC catalog error:", err);
      res.status(500).json({ error: "Failed to load syllabus catalog." });
    }
  });
  app.get("/api/cdc/pdf/:id", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid CDC document ID." });
      return;
    }
    const kindParam = req.query.kind === "general-resource" ? "general-resource" : "resource";
    const isDownload = req.query.download === "1";
    try {
      const { buffer, filename, contentType } = await fetchCdcPdfBuffer(id, kindParam);
      res.setHeader("Content-Type", contentType);
      res.setHeader(
        "Content-Disposition",
        `${isDownload ? "attachment" : "inline"}; filename="${filename}"`
      );
      res.setHeader("Content-Length", String(buffer.length));
      res.send(buffer);
    } catch (err) {
      console.error("CDC PDF fetch error:", err);
      res.status(502).json({
        error: err instanceof Error ? err.message : "Unable to load syllabus PDF."
      });
    }
  });
  app.post("/api/cdc/extract-topics", requireAuth, async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "GEMINI_API_KEY is not configured. Please add your key in Settings > Secrets to extract topics from PDFs.",
        code: "AI_NOT_CONFIGURED"
      });
      return;
    }
    const body = req.body;
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Valid CDC resource ID is required." });
      return;
    }
    const resourceKind = body.resourceKind === "general-resource" ? "general-resource" : "resource";
    const targetGrade = clampStr(body.grade, 60, "");
    const targetSubject = clampStr(body.subject, 80, "");
    const docTitle = clampStr(body.title, 180, `CDC Document #${id}`);
    fs5.mkdirSync(CDC_CACHE_DIR, { recursive: true });
    const cacheKey = `${resourceKind}-${id}-${targetGrade.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase() || "all"}`;
    const extractedCachePath = path6.join(CDC_CACHE_DIR, `extracted-${cacheKey}.json`);
    if (fs5.existsSync(extractedCachePath)) {
      const cachedTopics = JSON.parse(
        fs5.readFileSync(extractedCachePath, "utf-8")
      );
      res.json({ topics: cachedTopics, sourceTitle: docTitle, cached: true });
      return;
    }
    try {
      const { buffer, contentType } = await fetchCdcPdfBuffer(id, resourceKind);
      if (!contentType.includes("pdf") && buffer.slice(0, 4).toString() !== "%PDF") {
        res.status(400).json({
          error: "This resource is not a PDF document and cannot be auto-extracted."
        });
        return;
      }
      if (buffer.length > 16 * 1024 * 1024) {
        res.status(413).json({
          error: "This PDF exceeds 16 MB for automatic extraction. Download or view it directly."
        });
        return;
      }
      const interaction = await withRetry(
        () => ai.interactions.create({
          model: MODEL_NAME,
          store: false,
          system_instruction: "You are a Zambian Curriculum Development Centre (CDC) syllabus parser. Extract ONLY accurate topics, sub-topics, and specific competences/outcomes present in the supplied PDF.",
          input: [
            {
              type: "document",
              data: buffer.toString("base64"),
              mime_type: "application/pdf"
            },
            {
              type: "text",
              text: `Read this official CDC PDF ("${docTitle}") and extract structured syllabus units into JSON. ${targetGrade ? `Focus on ${targetGrade}.` : ""} ${targetSubject ? `Subject: ${targetSubject}.` : ""} Extract up to 18 units preserving exact codes and numbering.`
            }
          ],
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                topics: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      grade: { type: "string" },
                      code: { type: "string" },
                      topic: { type: "string" },
                      subTopics: { type: "array", items: { type: "string" } },
                      specificOutcomes: { type: "array", items: { type: "string" } },
                      competences: { type: "array", items: { type: "string" } },
                      values: { type: "array", items: { type: "string" } },
                      recommendedAids: { type: "array", items: { type: "string" } }
                    },
                    required: [
                      "grade",
                      "code",
                      "topic",
                      "subTopics",
                      "specificOutcomes",
                      "competences",
                      "values",
                      "recommendedAids"
                    ]
                  }
                }
              },
              required: ["topics"]
            }
          }
        })
      );
      const rawText = (interaction.output_text ?? "").trim();
      const parsed = JSON.parse(rawText);
      const topics = Array.isArray(parsed.topics) ? parsed.topics : [];
      fs5.writeFileSync(extractedCachePath, JSON.stringify(topics, null, 2));
      res.json({ topics, sourceTitle: docTitle, cached: false });
    } catch (err) {
      handleGeminiError(res, err);
    }
  });
  app.post("/api/generate", requireAuth, async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "GEMINI_API_KEY is not configured yet. Please add your Gemini API key in Settings > Secrets to generate AI documents. You can still browse the curriculum database, manage syllabi, and edit or print existing documents.",
        code: "AI_NOT_CONFIGURED"
      });
      return;
    }
    const body = req.body;
    const type = body.type;
    const framework = body.framework;
    if (!type || !ALLOWED_DOC_TYPES.includes(type)) {
      res.status(400).json({ error: "Invalid document type specified." });
      return;
    }
    if (!framework || !ALLOWED_FRAMEWORKS.includes(framework)) {
      res.status(400).json({ error: "Invalid curriculum framework (must be CBC or OBC)." });
      return;
    }
    const caller = req.caller;
    if (caller) {
      const check = checkUserEntitlement({
        uid: caller.uid,
        isAdmin: caller.isAdmin,
        action: "generate",
        docType: type,
        framework
      });
      if (!check.allowed) {
        res.status(check.statusCode || 402).json({
          error: check.error,
          code: check.code,
          usedThisMonth: check.usedThisMonth
        });
        return;
      }
    }
    const rawTerm = body.profile?.currentTerm;
    const safeTerm = rawTerm && ALLOWED_TERMS.includes(rawTerm) ? rawTerm : "Term 1";
    const grade = clampStr(body.grade, 80, "Grade 5");
    const subject = clampStr(body.subject, 100, "Mathematics");
    const topicIds = Array.isArray(body.topicIds) ? body.topicIds.slice(0, 30).map((id) => clampStr(id, 100)).filter(Boolean) : void 0;
    const subtopicIds = Array.isArray(body.subtopicIds) ? body.subtopicIds.slice(0, 60).map((id) => clampStr(id, 120)).filter(Boolean) : void 0;
    const outcomeIds = Array.isArray(body.outcomeIds) ? body.outcomeIds.slice(0, 80).map((id) => clampStr(id, 140)).filter(Boolean) : void 0;
    const dbContext = topicIds?.length || type === "scheme" ? curriculumDb.getCurriculumContext({
      framework,
      grade,
      subject,
      topicIds: topicIds?.length ? topicIds : void 0,
      subtopicIds: subtopicIds?.length ? subtopicIds : void 0,
      outcomeIds: outcomeIds?.length ? outcomeIds : void 0
    }) : body.curriculumContext;
    const safeLogo = sanitizeLogoDataUrl(body.profile?.schoolLogoDataUrl);
    const weeksCount = clampInt(body.weeksCount, 4, 14, 13);
    const lessonsPerWeek = clampInt(body.lessonsPerWeek, 1, 12, 5);
    const availablePeriods = clampInt(body.availablePeriods, 1, 200, weeksCount * lessonsPerWeek);
    const schemeId = typeof body.schemeId === "string" ? clampStr(body.schemeId, 120) : void 0;
    const forecastId = typeof body.forecastId === "string" ? clampStr(body.forecastId, 120) : void 0;
    const lessonPlanId = typeof body.lessonPlanId === "string" ? clampStr(body.lessonPlanId, 120) : void 0;
    const weekNumber = clampInt(body.weekNumber, 1, 14, 7);
    const dayOfWeek = typeof body.dayOfWeek === "string" ? clampStr(body.dayOfWeek, 20) : void 0;
    let upstreamDocContent;
    if (body.sourceDocumentContent && typeof body.sourceDocumentContent === "object") {
      const { schoolLogoDataUrl: _dropLogo, ...cleanedSource } = body.sourceDocumentContent;
      upstreamDocContent = cleanedSource;
    }
    const isAdminCaller = Boolean(caller?.isAdmin);
    if (!upstreamDocContent && isAdminCaller && type === "weekly_forecast" && schemeId) {
      const sRec = planningDb.getRecord(schemeId);
      if (sRec && sRec.content.kind === "scheme") {
        const wkRow = sRec.content.rows.find((r) => r.week === weekNumber);
        if (wkRow) upstreamDocContent = { schemeTitle: sRec.title, weekRow: wkRow };
      }
    } else if (!upstreamDocContent && isAdminCaller && type === "lesson_plan" && forecastId) {
      const fRec = planningDb.getRecord(forecastId);
      if (fRec && fRec.content.kind === "weekly_forecast") {
        const dayRow = dayOfWeek ? fRec.content.rows.find((r) => r.day.toUpperCase() === dayOfWeek.toUpperCase()) : fRec.content.rows[0];
        upstreamDocContent = { forecastTitle: fRec.title, dayRow, weekNumber: fRec.content.weekNumber };
      }
    } else if (!upstreamDocContent && isAdminCaller && type === "lesson_notes" && lessonPlanId) {
      const lpRec = planningDb.getRecord(lessonPlanId);
      if (lpRec && lpRec.content.kind === "lesson_plan") {
        const { schoolLogoDataUrl: _drop, ...cleanLp } = lpRec.content;
        upstreamDocContent = cleanLp;
      }
    }
    const ALLOWED_QTYPES = [
      "mcq",
      "true_false",
      "fill_blank",
      "short_answer",
      "structured",
      "practical",
      "competency_based"
    ];
    const ALLOWED_DIFF = [
      "foundational",
      "standard",
      "challenging",
      "mixed"
    ];
    const questionTypes = Array.isArray(body.questionTypes) ? body.questionTypes.filter((q) => ALLOWED_QTYPES.includes(q)) : void 0;
    const difficulty = body.difficulty && ALLOWED_DIFF.includes(body.difficulty) ? body.difficulty : "mixed";
    const questionCount = clampInt(body.questionCount, 3, 40, 12);
    const sanitizedPayload = {
      type,
      framework,
      grade,
      subject,
      topic: clampStr(body.topic, 300, "Core Curriculum Unit"),
      subTopic: clampStr(body.subTopic, 300, ""),
      specificOutcome: clampStr(body.specificOutcome, 400, ""),
      assessmentSchedule: clampStr(
        body.assessmentSchedule,
        140,
        "Week 5 Mid-Term & Weeks 12\u201313 End-of-Term Exams"
      ),
      weeksCount,
      lessonsPerWeek,
      availablePeriods,
      termStartDate: clampStr(body.termStartDate, 20, ""),
      weeklyTopicPlan: Array.isArray(body.weeklyTopicPlan) ? body.weeklyTopicPlan.slice(0, 14).map((item) => {
        const raw = item;
        return {
          week: clampInt(raw?.week, 1, 14, 1),
          topicId: typeof raw?.topicId === "string" ? clampStr(raw.topicId, 120) : void 0,
          topic: clampStr(raw?.topic, 240, ""),
          isMilestone: Boolean(raw?.isMilestone)
        };
      }).filter((item) => item.topic.length > 0) : void 0,
      weekNumber,
      dayOfWeek,
      durationMinutes: clampInt(body.durationMinutes, 30, 120, 40),
      eczLevel: clampStr(body.eczLevel, 100, "End-of-Term Assessment"),
      totalMarks: clampInt(body.totalMarks, 10, 100, 50),
      questionCount,
      difficulty,
      questionTypes,
      classroomContext: Array.isArray(body.classroomContext) ? body.classroomContext.slice(0, 8).map((c) => clampStr(c, 80)) : [],
      customNotes: clampStr(body.customNotes, 600, ""),
      schemeId,
      forecastId,
      lessonPlanId,
      sourceDocumentContent: upstreamDocContent,
      curriculumContext: dbContext,
      profile: {
        teacherName: clampStr(body.profile?.teacherName, 80, "Educator"),
        tsNumber: clampStr(body.profile?.tsNumber, 40, "TS-00000"),
        employeeNumber: clampStr(body.profile?.employeeNumber, 40, ""),
        jobTitle: clampStr(body.profile?.jobTitle, 60, "Class Teacher"),
        schoolName: clampStr(body.profile?.schoolName, 120, "School"),
        district: clampStr(body.profile?.district, 60, "Lusaka"),
        province: clampStr(body.profile?.province, 60, "Lusaka"),
        department: clampStr(body.profile?.department, 80, "Primary"),
        defaultBoys: clampInt(body.profile?.defaultBoys, 0, 120, 25),
        defaultGirls: clampInt(body.profile?.defaultGirls, 0, 120, 25),
        academicYear: clampStr(body.profile?.academicYear, 10, "2026"),
        currentTerm: safeTerm,
        showSchoolLogo: Boolean(body.profile?.showSchoolLogo)
      }
    };
    try {
      const interaction = await withRetry(
        () => ai.interactions.create({
          model: MODEL_NAME,
          store: false,
          system_instruction: buildSystemInstruction(sanitizedPayload.framework),
          input: buildGenerationPrompt(sanitizedPayload),
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: getSchemaForDocType(sanitizedPayload.type)
          }
        })
      );
      const rawText = (interaction.output_text ?? "").trim();
      if (!rawText) {
        res.status(502).json({ error: "Empty response received from the AI service." });
        return;
      }
      const parsed = JSON.parse(rawText);
      parsed.kind = sanitizedPayload.type;
      parsed.schoolName = sanitizedPayload.profile.schoolName;
      if (safeLogo && sanitizedPayload.profile.showSchoolLogo !== false) {
        parsed.schoolLogoDataUrl = safeLogo;
      } else {
        delete parsed.schoolLogoDataUrl;
      }
      if (sanitizedPayload.type === "scheme") {
        parsed.weeksCount = weeksCount;
        parsed.lessonsPerWeek = lessonsPerWeek;
        parsed.availablePeriods = availablePeriods;
        parsed.termStartDate = sanitizedPayload.termStartDate;
        if (Array.isArray(parsed.rows)) {
          parsed.rows = parsed.rows.map((row, idx) => ({
            ...row,
            week: Number(row.week) || idx + 1,
            date: typeof row.date === "string" && row.date.trim() ? row.date : formatWeekDateRange(sanitizedPayload.termStartDate, idx),
            specificOutcome: String(row.specificOutcome || row.specificCompetences || ""),
            specificCompetences: String(row.specificCompetences || row.specificOutcome || ""),
            content: String(row.content || ""),
            assessmentMethods: String(row.assessmentMethods || ""),
            remarks: String(row.remarks || "")
          }));
        }
      } else if (sanitizedPayload.type === "weekly_forecast" && schemeId) {
        parsed.schemeId = schemeId;
      } else if (sanitizedPayload.type === "lesson_plan") {
        if (schemeId) parsed.schemeId = schemeId;
        if (forecastId) parsed.forecastId = forecastId;
        if (weekNumber) parsed.weekNumber = weekNumber;
        if (dayOfWeek) parsed.dayOfWeek = dayOfWeek;
      } else if (sanitizedPayload.type === "assessment") {
        parsed.framework = framework;
        parsed.difficulty = difficulty;
        parsed.questionTypes = questionTypes;
      }
      if (caller) {
        recordUserUsage(caller.uid);
      }
      res.json({
        document: parsed,
        groundedTopicsCount: dbContext?.topics.length ?? 0,
        lineage: {
          schemeId,
          forecastId,
          lessonPlanId,
          weekNumber,
          dayOfWeek,
          sourceTopicIds: topicIds,
          sourceOutcomeIds: outcomeIds
        }
      });
    } catch (err) {
      handleGeminiError(res, err);
    }
  });
  app.post("/api/refine", requireAuth, async (req, res) => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({
        error: "GEMINI_API_KEY is not configured. Please add your key in Settings > Secrets.",
        code: "AI_NOT_CONFIGURED"
      });
      return;
    }
    const body = req.body;
    if (!body.type || !ALLOWED_DOC_TYPES.includes(body.type) || !body.document) {
      res.status(400).json({ error: "Valid document and document type are required." });
      return;
    }
    const docType = body.type;
    const instruction = clampStr(body.instruction, 400);
    if (!instruction) {
      res.status(400).json({ error: "Refinement instruction cannot be empty." });
      return;
    }
    const framework = body.framework && ALLOWED_FRAMEWORKS.includes(body.framework) ? body.framework : "CBC";
    const caller = req.caller;
    if (caller) {
      const check = checkUserEntitlement({
        uid: caller.uid,
        isAdmin: caller.isAdmin,
        action: "refine",
        docType,
        framework
      });
      if (!check.allowed) {
        res.status(check.statusCode || 402).json({
          error: check.error,
          code: check.code,
          usedThisMonth: check.usedThisMonth
        });
        return;
      }
    }
    const existingLogo = sanitizeLogoDataUrl(body.document.schoolLogoDataUrl);
    const docForPrompt = { ...body.document };
    delete docForPrompt.schoolLogoDataUrl;
    try {
      const interaction = await withRetry(
        () => ai.interactions.create({
          model: MODEL_NAME,
          store: false,
          system_instruction: buildSystemInstruction(framework),
          input: `Update the following Zambian teaching document JSON according to this teacher request: "${instruction}". Preserve the exact JSON structure, metadata, official topic codes, and curriculum alignment, modifying only the relevant pedagogical content, activities, aids, or questions.

Current document JSON:
${JSON.stringify(docForPrompt)}`,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: getSchemaForDocType(docType)
          }
        })
      );
      const rawText = (interaction.output_text ?? "").trim();
      if (!rawText) {
        res.status(502).json({ error: "Empty response received during refinement." });
        return;
      }
      const parsed = JSON.parse(rawText);
      parsed.kind = docType;
      if (existingLogo) {
        parsed.schoolLogoDataUrl = existingLogo;
      }
      if (caller) {
        recordUserUsage(caller.uid);
      }
      res.json({ document: parsed });
    } catch (err) {
      handleGeminiError(res, err);
    }
  });
  app.get("/api/billing/entitlement", requireAuth, (req, res) => {
    const caller = req.caller;
    if (!caller) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    const result = checkUserEntitlement({
      uid: caller.uid,
      isAdmin: caller.isAdmin,
      action: "generate"
    });
    res.json(result);
  });
  app.get("/api/admin/billing/summary", requireAdmin2, (_req, res) => {
    res.json(getBillingGateSummary());
  });
  app.post("/api/admin/billing/config", requireAdmin2, (req, res) => {
    const body = req.body;
    if (typeof body.requirePaidAccess !== "boolean") {
      res.status(400).json({ error: "requirePaidAccess must be a boolean." });
      return;
    }
    const enabled = setRequirePaidAccess(body.requirePaidAccess);
    res.json({ ok: true, requirePaidAccess: enabled });
  });
  app.post("/api/admin/billing/sync-subscription", requireAdmin2, (req, res) => {
    const body = req.body;
    if (!body.uid || typeof body.uid !== "string" || !body.packageId || typeof body.packageId !== "string" || !body.packageName || !body.status || !body.expiresAt) {
      res.status(400).json({ error: "Invalid subscription snapshot payload." });
      return;
    }
    const allowedStatuses = ["active", "trial", "expired", "suspended"];
    if (!allowedStatuses.includes(body.status)) {
      res.status(400).json({ error: "Invalid subscription status." });
      return;
    }
    syncServerSubscription({
      uid: body.uid,
      email: typeof body.email === "string" ? body.email : "",
      packageId: body.packageId,
      packageName: String(body.packageName),
      status: body.status,
      expiresAt: String(body.expiresAt),
      monthlyAiQuota: Number(body.monthlyAiQuota ?? 0),
      unlimitedAi: Boolean(body.unlimitedAi),
      allowedFrameworks: Array.isArray(body.allowedFrameworks) ? body.allowedFrameworks : ["CBC", "OBC"],
      allowedDocTypes: Array.isArray(body.allowedDocTypes) ? body.allowedDocTypes : [...ALLOWED_DOC_TYPES],
      allowWordExport: Boolean(body.allowWordExport),
      allowRecordsOfWork: Boolean(body.allowRecordsOfWork),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    });
    res.json({ ok: true });
  });
  app.delete("/api/admin/billing/subscriptions/:uid", requireAdmin2, (req, res) => {
    const uid = clampStr(req.params.uid, 128);
    if (!uid) {
      res.status(400).json({ error: "Valid subscriber uid is required." });
      return;
    }
    removeServerSubscription(uid);
    res.json({ ok: true });
  });
  app.post("/api/payments/webhook", (req, res) => {
    const secret = (process.env.MOMO_WEBHOOK_SECRET || "").trim();
    if (secret.length < 16) {
      res.status(503).json({
        error: "Automated Mobile Money webhook is not configured. Set MOMO_WEBHOOK_SECRET (min 16 chars) in Settings > Secrets, or verify payments manually in Admin > Payments.",
        code: "WEBHOOK_NOT_CONFIGURED"
      });
      return;
    }
    const sig = String(
      req.headers["x-momo-signature"] || req.headers["x-webhook-signature"] || req.headers["x-signature"] || ""
    );
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    if (!verifyWebhookSignature(rawBody, sig)) {
      res.status(401).json({ error: "Invalid webhook signature." });
      return;
    }
    const payload = req.body ?? {};
    recordWebhookReceipt({
      reference: String(payload.reference || payload.transactionRef || payload.id || "unknown"),
      provider: String(payload.provider || process.env.MOMO_PROVIDER || "mobile_money"),
      amountZmw: Number(payload.amountZmw ?? payload.amount ?? 0),
      status: String(payload.status || "received")
    });
    res.json({ ok: true, received: true });
  });
  const isCompiledServer = path6.extname(__filename) === ".js" || path6.extname(__filename) === ".mjs";
  const serveStaticProd = process.env.NODE_ENV === "production" || isCompiledServer && process.env.NODE_ENV !== "development";
  if (!serveStaticProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = resolveFrontendDir();
    if (distPath) {
      app.use(
        express.static(distPath, {
          index: false,
          setHeaders: (res, filePath) => {
            if (filePath.endsWith(".html")) {
              res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
            } else if (filePath.includes(`${path6.sep}assets${path6.sep}`)) {
              res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            }
          }
        })
      );
      app.get("*", (req, res) => {
        if (req.path.startsWith("/api/")) {
          res.status(404).json({ error: "API endpoint not found." });
          return;
        }
        if (req.path.startsWith("/assets/")) {
          res.status(404).type("text/plain").send("Asset not found.");
          return;
        }
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        res.sendFile(path6.join(distPath, "index.html"));
      });
    } else {
      console.error("Production frontend build (web/ or dist/) not found next to server.js.");
      app.get("*", (req, res) => {
        if (req.path.startsWith("/api/")) {
          res.status(404).json({ error: "API endpoint not found." });
          return;
        }
        res.status(503).type("html").send(
          '<!doctype html><html><body style="font-family:sans-serif;background:#0B1730;color:#E8EEF8;padding:40px"><h2>rYN Plan frontend folder is missing</h2><p>The server started, but neither <code>web/index.html</code> nor <code>dist/index.html</code> was found next to <code>server.js</code>.</p><p>Upload the full contents of <code>cpanel-deploy/</code> (or extract <code>rynplan-cpanel.zip</code>) so <code>web/</code> sits next to <code>server.js</code>.</p></body></html>'
        );
      });
    }
  }
  const onListening = () => {
    console.log(`rYN Plan server listening on ${PORT}`);
  };
  if (typeof PORT === "string") {
    app.listen(PORT, onListening);
  } else {
    app.listen(PORT, "0.0.0.0", onListening);
  }
}
startServer().catch((err) => {
  console.error("Failed to start rYN Plan server:", err);
  process.exit(1);
});

import { randomBytes, scryptSync } from "node:crypto";
import { isRecord } from "./model.js";

export interface DemoAccount {
  username: string;
  salt: string;
  passwordHash: string;
  admin: boolean;
}

export function normalizeUsername(value: unknown): string {
  const username = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    throw new Error("Benutzername: 3-40 Zeichen, nur a-z, 0-9, Punkt, _ oder -.");
  }
  return username;
}

function validateList(accounts: DemoAccount[]) {
  if (accounts.length < 2 || accounts.length > 200 ||
      new Set(accounts.map((account) => account.username)).size !== accounts.length ||
      accounts.filter((account) => account.admin).length !== 2) {
    throw new Error("Demo-Liste: 2-200 eindeutige Konten und genau zwei Administratoren erforderlich.");
  }
}

export function createDemoAccounts(usernames: string[], admins: string[]): DemoAccount[] {
  const names = usernames.map(normalizeUsername), administrators = admins.map(normalizeUsername);
  if (administrators.length !== 2 || new Set(administrators).size !== 2 ||
      administrators.some((name) => !names.includes(name))) {
    throw new Error("Genau zwei unterschiedliche Administratoren aus der Kontenliste auswaehlen.");
  }
  const accounts = names.map((username) => ({ username, admin: administrators.includes(username), salt: "", passwordHash: "" }));
  validateList(accounts);
  return accounts.map((account) => {
    const salt = randomBytes(16).toString("hex");
    return { ...account, salt, passwordHash: scryptSync(account.username, salt, 64).toString("hex") };
  });
}

export function parseDemoAccounts(json: string): DemoAccount[] {
  if (json.length > 100_000) throw new Error("DEMO_ACCOUNTS_JSON ist zu gross.");
  let document: unknown;
  try { document = JSON.parse(json); }
  catch { throw new Error("DEMO_ACCOUNTS_JSON enthaelt kein gueltiges JSON."); }
  if (!isRecord(document) || document.version !== 1 || !Array.isArray(document.accounts) ||
      document.accounts.length < 2 || document.accounts.length > 200) {
    throw new Error("DEMO_ACCOUNTS_JSON: Version 1 und eine Liste mit 2-200 Konten erforderlich.");
  }
  const accounts = document.accounts.map((value: unknown): DemoAccount => {
    if (!isRecord(value) || typeof value.username !== "string" ||
        normalizeUsername(value.username) !== value.username || typeof value.admin !== "boolean" ||
        typeof value.salt !== "string" || !/^[a-f0-9]{32}$/.test(value.salt) ||
        typeof value.passwordHash !== "string" || !/^[a-f0-9]{128}$/.test(value.passwordHash) ||
        Object.keys(value).some((key) => !["username", "admin", "salt", "passwordHash"].includes(key))) {
      throw new Error("Demo-Konto ungueltig: normalisierter Benutzername, Rolle, Salt und Passwort-Hash erforderlich. Keine Klartextpasswoerter hinterlegen.");
    }
    return { username: value.username, admin: value.admin, salt: value.salt, passwordHash: value.passwordHash };
  });
  validateList(accounts);
  return accounts;
}

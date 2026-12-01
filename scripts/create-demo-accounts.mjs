import { readFileSync } from "node:fs";
import { createDemoAccounts } from "../dist/accounts.js";

const input = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify({ version: 1, accounts: createDemoAccounts(input.usernames, input.admins) }));

import { defineRpcContract } from "@get-bb/plugin-sdk";
import { auditReportSchema, auditRequestSchema } from "./audit.js";

export const rpcContract = defineRpcContract({
  audit: { input: auditRequestSchema, output: auditReportSchema },
});

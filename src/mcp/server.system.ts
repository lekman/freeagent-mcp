import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { AdminPack, fetchFxRates } from "../admin/index.ts";
import { ClientFactory } from "../client/index.ts";
import { ConfigStore } from "../config/index.ts";
import { runTasksCli, WorkEvidence } from "../evidence/index.ts";
import { InvoiceDrafts } from "../invoices/index.ts";
import { TimesheetSync, TimesheetWriter } from "../timesheets/index.ts";
import { loadEnvFile } from "./env.system.ts";
import {
  registerAdminTools,
  registerInvoiceTools,
  registerTimesheetTools,
} from "./tools.ts";

/** Start the FreeAgent MCP server on stdio. */
export async function serveStdio(version: string): Promise<void> {
  loadEnvFile();
  const server = new McpServer({ name: "freeagent", version });
  const today = () => TimesheetSync.localDate(new Date());
  registerTimesheetTools(server, {
    sync: () =>
      new TimesheetSync(
        ClientFactory.fromEnvironment(),
        ConfigStore.load(),
        new WorkEvidence(runTasksCli),
      ),
    today,
    writer: () =>
      new TimesheetWriter(ClientFactory.fromEnvironment(), ConfigStore.load()),
  });
  registerInvoiceTools(server, {
    drafts: () => new InvoiceDrafts(ClientFactory.fromEnvironment()),
  });
  registerAdminTools(server, {
    pack: () =>
      new AdminPack(ClientFactory.fromEnvironment(), ConfigStore.load(), {
        fx: fetchFxRates,
        now: () => new Date(),
      }),
    today,
  });
  await server.connect(new StdioServerTransport());
}

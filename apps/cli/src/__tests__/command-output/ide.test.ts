import { describe, it, expect, vi } from "vitest";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import { registerIdeCommands } from "../../commands/ide.js";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
const register = (program: Parameters<typeof registerIdeCommands>[0]) =>
  registerIdeCommands(program, () => "http://server");
describe("bb ide common service", () => {
  setupCommandOutputTestEnvironment();
  it("pins import/reset revisions and rejects private or unsupported documents before any mutation",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"ide-prefs-cli-"));
    try {
      const file=join(directory,"document.json"),revisionFile=join(directory,"revisions.json");
      const revisions={"threadContextCard.pinned":3,"sidebar.updates.providerCli":4},document={schemaVersion:1,values:{"threadContextCard.pinned":false,"sidebar.updates.providerCli":true}};
      await writeFile(file,JSON.stringify(document));await writeFile(revisionFile,JSON.stringify(revisions));
      const apply=vi.fn(async()=>({document,revisions})),reset=vi.fn(async()=>({document,revisions}));
      stubServerApi({"v1.ide-tools.preferences.apply.$post":apply,"v1.ide-tools.preferences.reset.$post":reset});
      await runCommand(["ide","preferences","import",file,"--revisions",revisionFile],register);
      expect(apply).toHaveBeenCalledExactlyOnceWith({json:{document,expectedRevisions:revisions}});
      await runCommand(["ide","preferences","reset","--revisions",revisionFile],register);
      expect(reset).toHaveBeenCalledExactlyOnceWith({json:{expectedRevisions:revisions}});
      for(const invalid of [{...document,schemaVersion:2},{...document,values:{...document.values,credentials:"PRIVATE-CANARY"}}]){
        await writeFile(file,JSON.stringify(invalid));
        await expect(runCommand(["ide","preferences","import",file,"--revisions",revisionFile],register)).rejects.toThrow("process.exit:1");
      }
      expect(apply).toHaveBeenCalledTimes(1);expect(reset).toHaveBeenCalledTimes(1);
    } finally {await rm(directory,{recursive:true,force:true});}
  });
  it("prepares a draft without dispatching a request and pins search to explicit scope", async () => {
    const prepare = vi.fn(async () => ({
        schemaVersion: 1,
        context: "",
        draft: "Review",
        automaticModelCalls: 0,
        action: "review-in-composer",
      })),
      search = vi.fn(async () => ({
        projectId: "p",
        hostId: "h",
        query: "title",
        results: [],
        nextCursor: null,
        fileStatus: "not-requested",
      }));
    stubServerApi({
      "v1.ide-tools.prepare.$post": prepare,
      "v1.ide-tools.search.$post": search,
    });
    await runCommand(["ide", "helper", "Question"], register);
    expect(prepare).toHaveBeenCalledExactlyOnceWith({
      json: { question: "Question", context: "" },
    });
    await runCommand(
      [
        "ide",
        "search",
        "title",
        "--project",
        "p",
        "--host",
        "h",
        "--limit",
        "3",
      ],
      register,
    );
    expect(search).toHaveBeenCalledExactlyOnceWith(
      {
        json: {
          projectId: "p",
          hostId: "h",
          environmentId: null,
          query: "title",
          cursor: null,
          limit: 3,
        },
      },
      { init: { signal: undefined } },
    );
  });
  it("requires a project and host before a search", async () => {
    const search = vi.fn();
    stubServerApi({ "v1.ide-tools.search.$post": search });
    await expect(
      runCommand(["ide", "search", "needle", "--project", "p"], register),
    ).rejects.toThrow();
    expect(search).not.toHaveBeenCalled();
  });
  it("exports diagnostic and portable preference documents through the shared SDK", async () => {
    const diagnostics = vi.fn(async () => ({
        schemaVersion: 1,
        threadId: "t",
      })),
      prefs = vi.fn(async () => ({
        document: { schemaVersion: 1, values: {} },
        revisions: {},
      }));
    stubServerApi({
      "v1.ide-tools.diagnostics.$post": diagnostics,
      "v1.ide-tools.preferences.export.$post": prefs,
    });
    await runCommand(["ide", "diagnostics", "t"], register);
    await runCommand(["ide", "preferences", "export"], register);
    expect(diagnostics).toHaveBeenCalledExactlyOnceWith({
      json: { threadId: "t" },
    });
    expect(prefs).toHaveBeenCalledExactlyOnceWith({ json: {} });
  });
});

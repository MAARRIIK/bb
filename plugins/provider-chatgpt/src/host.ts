import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, type Result } from "./contracts.js";
import { Account, beginLogin, LoginError, type Phase } from "./auth.js";
import { listModels } from "./api.js";
export { experimental_providerBridge } from "./bridge.js";

const account = new Account();
let login: Awaited<ReturnType<typeof beginLogin>> | undefined;
let phase: Phase = "idle";
let last: Promise<unknown> = Promise.resolve();
export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    connection(input, context) {
      const execute = async (): Promise<Result> => {
        let connected = false;
        try {
          connected = (await account.snapshot()).connected;
          if (input.action === "login" && !connected && !login) {
            const lease = context.experimental_retainWorker();
            const cancel = () => login?.cancel();
            try {
              login = await beginLogin(account, (next) => {
                phase = next;
                if (next !== "waiting" && next !== "exchanging") {
                  login = undefined;
                  context.lifecycle.signal.removeEventListener("abort", cancel);
                  lease.dispose();
                }
              });
              context.lifecycle.signal.addEventListener("abort", cancel, {
                once: true,
              });
              if (context.lifecycle.signal.aborted) cancel();
            } catch (e) {
              lease.dispose();
              throw e;
            }
          }
          if (input.action === "cancel") login?.cancel();
          if (input.action === "logout") {
            login?.cancel();
            phase = (await account.logout())
              ? "idle"
              : "revocation_unconfirmed";
            connected = false;
          }
          if (input.action === "models") {
            const models = await listModels(account);
            return {
              phase: "connected",
              connected: true,
              email: await account.email(),
              models: models.map((m) => m.displayName),
            };
          }
          if (!connected && phase === "connected") phase = "idle";
          return {
            ...(connected ? { email: await account.email() } : {}),
            phase: connected ? "connected" : phase,
            connected,
            ...(phase === "waiting" && login ? { url: login.url } : {}),
          };
        } catch (e) {
          return {
            phase: e instanceof LoginError ? e.phase : "failed",
            connected,
          };
        }
      };
      const op = last.then(execute, execute);
      last = op;
      return op;
    },
  },
});

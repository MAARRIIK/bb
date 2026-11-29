import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./contracts.js";
import { groupCodexConversation } from "./codex.js";
import { withCodexRpc } from "./codex-rpc.js";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    groupCodex(input, context) {
      return withCodexRpc(context.signal, (rpc) =>
        groupCodexConversation(rpc, input),
      );
    },
  },
});

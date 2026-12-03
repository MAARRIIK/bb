import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const apiProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  environmentVariable: z.string(),
  documentationUrl: z.url(),
});

export const piApiProvidersContract = defineRpcContract({
  "freellmapi-setup.get": {
    input: z.object({ language: z.enum(["en", "ru"]).default("en") }).strict(),
    output: z.object({
      title: z.string(),
      description: z.string(),
      disclosure: z.string(),
      action: z.string(),
      skip: z.string(),
      review: z.string(),
      prompt: z.string(),
    }),
  },
  "api-providers.list": {
    input: z.object({}).strict(),
    output: z.object({ providers: z.array(apiProviderSchema) }),
  },
});

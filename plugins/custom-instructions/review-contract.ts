import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  instructionsReviewStateSchema,
  instructionsReviewInputSchema,
} from "./review-schema.js";

export const instructionsReviewContract = defineRpcContract({
  "review.get": {
    input: z.object({}).strict(),
    output: instructionsReviewStateSchema,
  },
  "review.acknowledge": {
    input: instructionsReviewInputSchema,
    output: instructionsReviewStateSchema,
  },
});

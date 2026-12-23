import { z } from "zod";
import { gitRefSchema } from "@/lib/validation/git-checkout";

export const indexRepositorySchema = z
  .object({
    ref: gitRefSchema.optional(),
  })
  .default({});

export const listRevisionsQuerySchema = z.object({
  page: z.coerce
    .number()
    .int("Page must be a whole number.")
    .min(1, "Page must be at least 1.")
    .max(1000, "Page must be 1000 or less.")
    .default(1),
  perPage: z.coerce
    .number()
    .int("perPage must be a whole number.")
    .min(1, "perPage must be at least 1.")
    .max(100, "perPage must be 100 or less.")
    .default(20),
});

export type IndexRepositoryInput = z.infer<typeof indexRepositorySchema>;
export type ListRevisionsQuery = z.infer<typeof listRevisionsQuerySchema>;

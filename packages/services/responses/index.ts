import { eq, and, desc, sql, gte, lte, ilike, count } from "@repo/database";
import db, {
  formsTable,
  formFieldsTable,
  formResponsesTable,
  responseAnswersTable,
} from "@repo/database";
import type { SubmitResponseInput, ListResponsesInput } from "@repo/validators/responses";
import type { FormResponse, PaginatedResponses } from "@repo/types/responses";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mapResponse(
  row: typeof formResponsesTable.$inferSelect,
  answers: typeof responseAnswersTable.$inferSelect[]
): FormResponse {
  return {
    id: row.id,
    formId: row.formId,
    status: row.status as FormResponse["status"],
    respondentEmail: row.respondentEmail ?? null,
    respondentName: row.respondentName ?? null,
    completionTimeSeconds: row.completionTimeSeconds ?? null,
    submittedAt: row.submittedAt ?? null,
    answers: answers.map((a) => ({
      id: a.id,
      responseId: a.responseId,
      fieldId: a.fieldId,
      value: a.value ?? null,
      valueArray: (a.valueArray as string[] | null) ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class ResponsesService {
  /**
   * Submit a response to a form (public - no auth required)
   * Validates field requirements server-side
   */
  async submitResponse(
    input: SubmitResponseInput,
    meta?: { ipAddress?: string; userAgent?: string; referrer?: string }
  ): Promise<{ responseId: string; successMessage: string }> {
    // Fetch form to check visibility and settings
    const [form] = await db
      .select()
      .from(formsTable)
      .where(eq(formsTable.id, input.formId))
      .limit(1);

    if (!form) throw new Error("FORM_NOT_FOUND");
    if (form.visibility === "unpublished") throw new Error("FORM_NOT_ACCEPTING_RESPONSES");
    if (form.isArchived) throw new Error("FORM_NOT_ACCEPTING_RESPONSES");

    // Check max responses limit
    if (form.maxResponses) {
      const countResult = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(formResponsesTable)
        .where(eq(formResponsesTable.formId, input.formId));

      if ((countResult[0]?.total ?? 0) >= form.maxResponses) {
        throw new Error("FORM_RESPONSE_LIMIT_REACHED");
      }
    }

    // Check close date
    if (form.closeAfterDate && new Date() > form.closeAfterDate) {
      throw new Error("FORM_CLOSED");
    }

    // Fetch required fields to validate completeness
    const fields = await db
      .select()
      .from(formFieldsTable)
      .where(eq(formFieldsTable.formId, input.formId));

    const requiredFields = fields.filter((f) => f.required);
    const answerMap = new Map(input.answers.map((a) => [a.fieldId, a]));

    for (const field of requiredFields) {
      const answer = answerMap.get(field.id);
      const hasValue =
        answer &&
        (
          (answer.value !== undefined && answer.value !== "") ||
          (answer.valueArray && answer.valueArray.length > 0)
        );
      if (!hasValue) {
        throw new Error(`REQUIRED_FIELD_MISSING:${field.id}`);
      }
    }

    // Insert response record
    const [response] = await db
      .insert(formResponsesTable)
      .values({
        formId: input.formId,
        respondentEmail: input.respondentEmail,
        respondentName: input.respondentName,
        completionTimeSeconds: input.completionTimeSeconds,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
        referrer: meta?.referrer,
        status: "completed",
      })
      .returning();

    if (!response) throw new Error("FAILED_TO_CREATE_RESPONSE");

    // Insert answers
    if (input.answers.length > 0) {
      await db.insert(responseAnswersTable).values(
        input.answers.map((a) => ({
          responseId: response.id,
          fieldId: a.fieldId,
          formId: input.formId,
          value: a.value,
          valueArray: a.valueArray ?? undefined,
        }))
      );
    }

    return {
      responseId: response.id,
      successMessage: form.successMessage ?? "Thank you for your response!",
    };
  }

  /**
   * List responses for a form (creator only)
   */
  async listResponses(
    input: ListResponsesInput,
    creatorId: string
  ): Promise<PaginatedResponses> {
    // Verify ownership
    const [form] = await db
      .select({ id: formsTable.id })
      .from(formsTable)
      .where(
        and(
          eq(formsTable.id, input.formId),
          eq(formsTable.creatorId, creatorId)
        )
      )
      .limit(1);

    if (!form) throw new Error("FORM_NOT_FOUND_OR_UNAUTHORIZED");

    const conditions = [eq(formResponsesTable.formId, input.formId)];

    if (input.status) conditions.push(eq(formResponsesTable.status, input.status));
    if (input.from) conditions.push(gte(formResponsesTable.submittedAt, new Date(input.from)));
    if (input.to) conditions.push(lte(formResponsesTable.submittedAt, new Date(input.to)));
    if (input.search) {
      conditions.push(
        sql`(${formResponsesTable.respondentEmail} ILIKE ${`%${input.search}%`} OR ${formResponsesTable.respondentName} ILIKE ${`%${input.search}%`})`
      );
    }

    const offset = (input.page - 1) * input.limit;

    const [countResult] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(formResponsesTable)
      .where(and(...conditions));

    const responses = await db
      .select()
      .from(formResponsesTable)
      .where(and(...conditions))
      .orderBy(desc(formResponsesTable.submittedAt))
      .limit(input.limit)
      .offset(offset);

    const responseIds = responses.map((r) => r.id);
    let answers: typeof responseAnswersTable.$inferSelect[] = [];

    if (responseIds.length > 0) {
      answers = await db
        .select()
        .from(responseAnswersTable)
        .where(
          sql`${responseAnswersTable.responseId} = ANY(${sql.raw(
            `ARRAY['${responseIds.join("','")}']::uuid[]`
          )})`
        );
    }

    // Group answers by responseId
    const answersMap = new Map<string, typeof responseAnswersTable.$inferSelect[]>();
    for (const answer of answers) {
      const arr = answersMap.get(answer.responseId) ?? [];
      arr.push(answer);
      answersMap.set(answer.responseId, arr);
    }

    const total = countResult?.total ?? 0;
    return {
      data: responses.map((r) => mapResponse(r, answersMap.get(r.id) ?? [])),
      total,
      page: input.page,
      limit: input.limit,
      totalPages: Math.ceil(total / input.limit),
    };
  }

  /**
   * Get a single response by id (creator only)
   */
  async getResponseById(
    responseId: string,
    creatorId: string
  ): Promise<FormResponse | null> {
    const [response] = await db
      .select({
        response: formResponsesTable,
        formCreatorId: formsTable.creatorId,
      })
      .from(formResponsesTable)
      .innerJoin(formsTable, eq(formResponsesTable.formId, formsTable.id))
      .where(eq(formResponsesTable.id, responseId))
      .limit(1);

    if (!response) return null;
    if (response.formCreatorId !== creatorId) throw new Error("UNAUTHORIZED");

    const answers = await db
      .select()
      .from(responseAnswersTable)
      .where(eq(responseAnswersTable.responseId, responseId));

    return mapResponse(response.response, answers);
  }

  /**
   * Export responses as CSV string
   */
  async exportResponsesCsv(formId: string, creatorId: string): Promise<string> {
    const [form] = await db
      .select()
      .from(formsTable)
      .where(
        and(
          eq(formsTable.id, formId),
          eq(formsTable.creatorId, creatorId)
        )
      )
      .limit(1);

    if (!form) throw new Error("FORM_NOT_FOUND_OR_UNAUTHORIZED");

    const fields = await db
      .select()
      .from(formFieldsTable)
      .where(eq(formFieldsTable.formId, formId))
      .orderBy(sql`${formFieldsTable.order} asc`);

    const responses = await db
      .select()
      .from(formResponsesTable)
      .where(eq(formResponsesTable.formId, formId))
      .orderBy(desc(formResponsesTable.submittedAt));

    const answers = await db
      .select()
      .from(responseAnswersTable)
      .where(eq(responseAnswersTable.formId, formId));

    // Build CSV header
    const headers = [
      "Response ID",
      "Submitted At",
      "Respondent Name",
      "Respondent Email",
      "Completion Time (s)",
      ...fields.map((f) => f.label),
    ];

    const answersByResponse = new Map<string, Map<string, string>>();
    for (const ans of answers) {
      if (!answersByResponse.has(ans.responseId)) {
        answersByResponse.set(ans.responseId, new Map());
      }
      const value = ans.valueArray
        ? (ans.valueArray as string[]).join("; ")
        : (ans.value ?? "");
      answersByResponse.get(ans.responseId)!.set(ans.fieldId, value);
    }

    const rows = responses.map((r) => {
      const fieldAnswers = answersByResponse.get(r.id) ?? new Map();
      return [
        r.id,
        r.submittedAt?.toISOString() ?? "",
        r.respondentName ?? "",
        r.respondentEmail ?? "",
        r.completionTimeSeconds?.toString() ?? "",
        ...fields.map((f) => {
          const val = fieldAnswers.get(f.id) ?? "";
          return `"${val.replace(/"/g, '""')}"`;
        }),
      ].join(",");
    });

    return [headers.map((h) => `"${h}"`).join(","), ...rows].join("\n");
  }

  /**
   * Mark a response as spam
   */
  async markAsSpam(responseId: string, creatorId: string): Promise<void> {
    const [response] = await db
      .select({ formId: formResponsesTable.formId })
      .from(formResponsesTable)
      .where(eq(formResponsesTable.id, responseId))
      .limit(1);

    if (!response) throw new Error("RESPONSE_NOT_FOUND");

    const [form] = await db
      .select({ creatorId: formsTable.creatorId })
      .from(formsTable)
      .where(eq(formsTable.id, response.formId))
      .limit(1);

    if (!form || form.creatorId !== creatorId) throw new Error("UNAUTHORIZED");

    await db
      .update(formResponsesTable)
      .set({ status: "spam" })
      .where(eq(formResponsesTable.id, responseId));
  }
}

export const responsesService = new ResponsesService();

import OpenAI from "openai";

type ReviewRequest = {
  name?: unknown;
  address?: unknown;
  area?: unknown;
  category?: unknown;
};

type ReviewSummary = {
  verdict: "recommended" | "mixed" | "not_recommended" | "insufficient_evidence";
  summary: string;
  whyPeopleLikeIt: string[];
  cautions: string[];
  bestFor: string;
  confidence: "high" | "medium" | "low";
};

const reviewSchema = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["recommended", "mixed", "not_recommended", "insufficient_evidence"],
    },
    summary: { type: "string" },
    whyPeopleLikeIt: {
      type: "array",
      items: { type: "string" },
      maxItems: 4,
    },
    cautions: {
      type: "array",
      items: { type: "string" },
      maxItems: 4,
    },
    bestFor: { type: "string" },
    confidence: {
      type: "string",
      enum: ["high", "medium", "low"],
    },
  },
  required: [
    "verdict",
    "summary",
    "whyPeopleLikeIt",
    "cautions",
    "bestFor",
    "confidence",
  ],
  additionalProperties: false,
} as const;

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function isReviewSummary(value: unknown): value is ReviewSummary {
  if (!value || typeof value !== "object") return false;
  const summary = value as Partial<ReviewSummary>;
  return (
    typeof summary.summary === "string" &&
    typeof summary.bestFor === "string" &&
    Array.isArray(summary.whyPeopleLikeIt) &&
    summary.whyPeopleLikeIt.every((item) => typeof item === "string") &&
    Array.isArray(summary.cautions) &&
    summary.cautions.every((item) => typeof item === "string") &&
    ["recommended", "mixed", "not_recommended", "insufficient_evidence"].includes(
      summary.verdict ?? "",
    ) &&
    ["high", "medium", "low"].includes(summary.confidence ?? "")
  );
}

export async function POST(request: Request) {
  if (!process.env.OPENAI_API_KEY) {
    return Response.json(
      { error: "Add OPENAI_API_KEY to enable AI review verification." },
      { status: 503 },
    );
  }

  let body: ReviewRequest;
  try {
    body = (await request.json()) as ReviewRequest;
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const name = cleanText(body.name, 160);
  const address = cleanText(body.address, 240);
  const area = cleanText(body.area, 120);
  const category = cleanText(body.category, 80);
  if (!name || (!address && !area)) {
    return Response.json(
      { error: "A place name and location are required." },
      { status: 400 },
    );
  }

  try {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await openai.responses.create({
      model: process.env.OPENAI_REVIEW_MODEL ?? "gpt-5.4-mini",
      store: false,
      tools: [{ type: "web_search", search_context_size: "medium" }],
      tool_choice: "required",
      include: ["web_search_call.action.sources"],
      input: [
        {
          role: "system",
          content:
            "You verify travel recommendations using current web evidence. Search for independent, recent customer reviews and reputable local coverage. Distinguish repeated themes from one-off complaints. Be candid about sparse or conflicting evidence. Never invent review details. Keep each bullet concise and useful to a traveler.",
        },
        {
          role: "user",
          content: `Verify whether this ${category || "recommended place"} is genuinely worth visiting:
Name: ${name}
Address: ${address || "Not provided"}
Area: ${area}

Explain why people recommend it, recurring negative feedback or practical cautions, who it is best for, and your confidence based on the quality and consistency of sources. Search the web before answering.`,
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "place_review_summary",
          strict: true,
          schema: reviewSchema,
        },
      },
    });

    const parsed: unknown = JSON.parse(response.output_text);
    if (!isReviewSummary(parsed)) {
      throw new Error("The review response did not match the expected format.");
    }

    const sourceUrls = response.output.flatMap((item) => {
      if (item.type !== "web_search_call" || item.action.type !== "search") return [];
      return item.action.sources?.map((source) => source.url) ?? [];
    });
    if (sourceUrls.length === 0) {
      throw new Error("The review check completed without web sources.");
    }
    const sources = [...new Set(sourceUrls)]
      .filter((url) => url.startsWith("https://") || url.startsWith("http://"))
      .slice(0, 8)
      .map((url) => {
        try {
          return { title: new URL(url).hostname.replace(/^www\./, ""), url };
        } catch {
          return { title: "Source", url };
        }
      });

    return Response.json({
      ...parsed,
      sources,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Review verification failed", error);
    return Response.json(
      { error: "The review check failed. Please try again shortly." },
      { status: 502 },
    );
  }
}

import { renderToStaticMarkup } from "react-dom/server"
import { expect, test } from "vitest"
import { LanguageProvider } from "@magi/i18n/react"
import {
  createEntityId,
  magiPersonas,
  type ConversationID,
  type MagiReview,
  type RunRecord,
} from "@magi/chat/contracts"
import { MagiCouncil, MagiReviewDetail } from "./app"

const conversationId = createEntityId<ConversationID>()
const fixture = (): RunRecord => {
  const model = { provider: "openai", model: "fixture" } as const
  const member = { model, variant: "low" as const }
  const reviews: MagiReview[] = magiPersonas.map((persona) => ({
    persona,
    round: "initial",
    text: "Public reason. Observation detail.",
    judgment: {
      versionId: "original",
      verdict: "approve",
      reason: `Public reason for ${persona}.`,
      observations: [{ point: `Observation for ${persona}`, implication: "Observation detail." }],
      concerns: [],
    },
  }))
  return {
    id: createEntityId(),
    branchId: createEntityId(),
    promptMessageId: createEntityId(),
    model,
    status: "completed",
    attempt: 1,
    pauseRequested: false,
    checkpointRevision: 0,
    executionGeneration: 0,
    createdAt: "2026-11-03T00:00:00Z",
    checkpoint: {
      phase: "before-continuation",
      modelSteps: 3,
      toolCallCount: 0,
      synthesisRequested: false,
      inactivityRetryUsed: false,
      afterSequence: 0,
      partialMessageIds: [],
      magi: {
        protocol: "approval-v1",
        sourceRunId: createEntityId(),
        settings: { melchior: member, balthasar: member, casper: member },
        reviews,
        approval: {
          versions: [{ id: "original", kind: "original", text: "Original answer" }],
          result: {
            status: "approved",
            round: "initial",
            versionId: "original",
            counts: { approve: 3, revise: 0, withhold: 0 },
          },
        },
      },
    },
  }
}

test("a completed council still links to all three opinions even without a revision", () => {
  const run = fixture()
  const html = renderToStaticMarkup(<MagiCouncil conversationId={conversationId} run={run} />)
  expect(html).toContain('data-completed="true"')
  expect(html).toContain("Review completed · No changes")
  expect(html).toContain("Review details")
  expect(html).toContain(`/s/${conversationId}/magi/${run.id}`)
  expect(html).not.toContain("Public reason")
  const detail = renderToStaticMarkup(<MagiReviewDetail run={run} />)
  for (const persona of magiPersonas) expect(detail.split(`Public reason for ${persona}.`)).toHaveLength(2)
  expect(detail.match(/Observation detail\./g)).toHaveLength(3)
  expect(detail).toContain("fixture")
})

test("Korean review chrome is consistent for running and completed reviews", () => {
  const run = fixture()
  for (const [status, label] of [
    ["running", "검토 중"],
    ["completed", "검토 완료 · 변경 없음"],
  ] as const) {
    const html = renderToStaticMarkup(
      <LanguageProvider preference="ko" languages={[]} onChange={() => undefined}>
        <MagiCouncil conversationId={conversationId} run={{ ...run, status }} />
      </LanguageProvider>,
    )
    expect(html).toContain('aria-label="MAGI 검토"')
    expect(html).toContain(label)
    expect(html).toContain("검토 상세")
    expect(html).not.toContain("Review details")
  }
})

test("original approvals never appear as final-round judgments while the candidate is being reviewed", () => {
  const run = fixture()
  const magi = run.checkpoint!.magi!
  const pending: RunRecord = {
    ...run,
    status: "running",
    checkpoint: {
      ...run.checkpoint!,
      magi: {
        ...magi,
        approval: {
          versions: [...magi.approval!.versions, { id: "candidate", kind: "revised", text: "Revised answer" }],
          revision: {
            sourceVersionId: "original",
            versionId: "candidate",
            summary: "Changed an assumption.",
            resolutions: [],
          },
        },
      },
    },
  }
  const html = renderToStaticMarkup(<MagiCouncil conversationId={conversationId} run={pending} />)
  expect(html.match(/data-verdict="running"/g)).toHaveLength(3)
  expect(html).toContain("Review details")
  expect(html).not.toContain('data-verdict="approve"')
  const detail = renderToStaticMarkup(<MagiReviewDetail run={pending} />)
  expect(detail).toContain("This persona is reviewing the answer")
  expect(detail).toContain("Earlier review")
})

test("a failed persona is labeled as execution failure rather than a withheld judgment", () => {
  const run = fixture()
  const magi = run.checkpoint!.magi!
  const failed: RunRecord = {
    ...run,
    status: "paused",
    checkpoint: {
      ...run.checkpoint!,
      magi: {
        ...magi,
        reviews: magi.reviews.filter((entry) => entry.persona !== "casper"),
        executionFailures: [
          {
            stage: "initial-review",
            persona: "casper",
            versionId: "original",
            code: "provider_inactivity_timeout",
            message: "The model stopped producing events.",
          },
        ],
      },
    },
  }
  const html = renderToStaticMarkup(<MagiCouncil conversationId={conversationId} run={failed} />)
  expect(html).toContain("Review failed")
  expect(html).not.toContain("Review paused")
  expect(html).toContain('data-verdict="failed"')
  expect(html).not.toContain('data-verdict="withhold"')
})

test("revision errors have explicit retry labels while user pauses remain pauses", () => {
  const run = fixture()
  const magi = run.checkpoint!.magi!
  const failed: RunRecord = {
    ...run,
    status: "paused",
    pauseReason: "magi_review_failed",
    checkpoint: {
      ...run.checkpoint!,
      magi: {
        ...magi,
        approval: { versions: magi.approval!.versions },
        executionFailures: [{ stage: "revision", code: "revision_format", message: "Invalid JSON" }],
      },
    },
  }
  const html = renderToStaticMarkup(
    <MagiCouncil conversationId={conversationId} run={failed} onContinue={() => undefined} />,
  )
  expect(html).toContain("Answer revision failed")
  expect(html).toContain("Retry answer revision")
  expect(html).toContain("Completed steps are saved")
  expect(renderToStaticMarkup(<MagiReviewDetail run={failed} />)).toContain("Answer revision failed")
  const paused: RunRecord = {
    ...failed,
    pauseReason: "user_requested",
    checkpoint: { ...failed.checkpoint!, magi: { ...failed.checkpoint!.magi!, executionFailures: [] } },
  }
  const pauseHtml = renderToStaticMarkup(
    <MagiCouncil conversationId={conversationId} run={paused} onContinue={() => undefined} />,
  )
  expect(pauseHtml).toContain("Review paused")
  expect(pauseHtml).toContain("Continue unfinished step")
  expect(pauseHtml).not.toContain("Retry answer revision")
})

test("disputed results retain their feedback and follow-up action", () => {
  const run = fixture()
  const magi = run.checkpoint!.magi!
  const disputed: RunRecord = {
    ...run,
    checkpoint: {
      ...run.checkpoint!,
      magi: {
        ...magi,
        reviews: [
          ...magi.reviews,
          ...(["revise", "withhold"] as const).map(
            (verdict, index): MagiReview => ({
              persona: index === 0 ? "casper" : "balthasar",
              round: "final",
              text: "Final judgment",
              judgment: {
                versionId: "candidate",
                verdict,
                reason: `Final ${verdict} reason`,
                concerns: [
                  {
                    id: `concern-${index}`,
                    problem: "Uncertain assumption",
                    basis: "Missing supporting evidence",
                    impact: "The conclusion could change",
                    requirement: "Explain sensitivity to the assumption",
                  },
                ],
              },
            }),
          ),
          { ...magi.reviews[0]!, round: "final" },
        ],
        approval: {
          ...magi.approval!,
          result: {
            status: "disputed",
            round: "final",
            versionId: "candidate",
            counts: { approve: 1, revise: 1, withhold: 1 },
          },
        },
      },
    },
  }
  const html = renderToStaticMarkup(
    <MagiCouncil conversationId={conversationId} run={disputed} onFollowUp={() => undefined} />,
  )
  expect(html).toContain("Uncertain assumption")
  expect(html).toContain("Revision requested")
  expect(html).toContain("Revise with feedback")
})

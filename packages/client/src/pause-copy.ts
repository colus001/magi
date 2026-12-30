export const pauseCopy = (reason: string | undefined): string => {
  if (reason === "question") return "Awaiting your answer"
  if (reason === "magi_review_upgrade_required")
    return "This review started in an earlier format. Restart the MAGI review to use version-specific judgments; earlier assessments stay saved."
  if (reason === "magi_question") return "MAGI is waiting for your perspective."
  if (reason === "magi_review_failed")
    return "The review paused without a recorded step-specific cause. Continue the unfinished step; saved judgments are preserved."
  switch (reason) {
    case "user_requested":
      return "Your response is paused. Continue from the saved checkpoint when you are ready."
    case "server_stopped":
      return "The server stopped during this response. Continue from the saved checkpoint."
    case "provider_transport_failed":
    case "provider_stream_incomplete":
    case "provider_interrupted":
      return "The model connection was interrupted. Check your network, then retry. Your message and attachments are saved."
    case "provider_authentication_failed":
      return "The provider rejected its credentials. Reconnect it in Settings > Providers, then retry."
    case "provider_access_denied":
      return "This account cannot access the model. Check provider permissions or choose another model."
    case "attachment_unsupported":
      return "This model cannot process one of your attachments. Choose a compatible model, or edit the message to remove the attachment."
    case "attachment_expired":
      return "An attached image or video has expired. Edit the message and attach the file again."
    case "provider_invalid_request":
      return "The model rejected this request. Check its supported inputs and settings, or edit the message and attachments."
    case "model_unsupported":
      return "This model is unavailable for your account. Choose another model and start over."
    case "model_resolution_failed":
      return "Model information could not be loaded. Check your connection and provider settings, then retry."
    case "context_window_exceeded":
      return "This request exceeds the model's context limit. Choose a larger-context model or shorten the message."
    case "provider_rate_limited":
      return "The provider's rate limit was reached. Wait a moment before retrying, or choose another provider."
    case "provider_quota_exceeded":
      return "The provider's usage quota is exhausted. Check your account limits or choose another provider."
    case "provider_unavailable":
      return "The provider is temporarily unavailable. Retry when it recovers, or choose another provider."
    case "provider_content_policy":
      return "The provider declined this request under its content policy. Edit the message or attachments before retrying."
    case "request_preparation_failed":
      return "The request could not be prepared. Check your connection and attachments, then retry."
    case "tool_execution_failed":
      return "A research tool did not complete. Retry from the saved checkpoint."
    default:
      return "The response could not complete. Retry, choose another model, or edit your message. Your message and attachments are saved."
  }
}

import { defaultAttachmentPolicy, type AttachmentPolicy } from "@magi/chat/contracts"

export const attachmentPolicy = (
  maxVideoBytes = defaultAttachmentPolicy.maxVideoBytes,
  mediaRetentionSeconds = defaultAttachmentPolicy.mediaRetentionSeconds,
): AttachmentPolicy => {
  // The provider's 2 GB ceiling also fits PostgreSQL's integer attachment-size column.
  if (!Number.isSafeInteger(maxVideoBytes) || maxVideoBytes < 1 || maxVideoBytes > 2_000_000_000)
    throw new TypeError("MAGI_MAX_VIDEO_BYTES must be a positive integer no greater than 2000000000")
  if (!Number.isSafeInteger(mediaRetentionSeconds) || mediaRetentionSeconds < 1 || mediaRetentionSeconds > 31_536_000)
    throw new TypeError("MAGI_MEDIA_RETENTION_SECONDS must be a positive integer no greater than 31536000")
  return { ...defaultAttachmentPolicy, maxVideoBytes, mediaRetentionSeconds }
}

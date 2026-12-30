export const captureMessageTime = () => ({
  sentAt: new Date().toISOString(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
})

export const downloadFile = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  // Safari may consume the blob after the click handler has finished.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

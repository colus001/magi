export const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

export const isHttpsUrl = (value: string) => {
  try {
    return new URL(value).protocol === "https:"
  } catch {
    return false
  }
}

export const isCloudConnectionUrl = (value: string, applicationOrigin: string) => {
  if (!isHttpUrl(value)) return false
  const url = new URL(value)
  return url.searchParams.get("magi-connect") === "1" && url.searchParams.get("returnOrigin") === applicationOrigin
}

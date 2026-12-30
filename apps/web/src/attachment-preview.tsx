import { useEffect, useState } from "react"
import { FilePlus2 } from "lucide-react"
import { selectedFileMediaType } from "./attachments"

export function AttachmentPreview({ file }: { readonly file: File }) {
  const [url, setUrl] = useState<string>()
  const mediaType = selectedFileMediaType(file)
  const image = mediaType.startsWith("image/")
  const video = mediaType.startsWith("video/")
  useEffect(() => {
    if ((!image && !video) || file.size === 0) return
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file, image, video])
  if (image && url) return <img className="attachment-preview" src={url} alt="" />
  if (video && url)
    return (
      <video
        className="attachment-preview"
        src={url}
        muted
        playsInline
        preload="metadata"
        aria-label={`Video preview: ${file.name}`}
      />
    )
  return <FilePlus2 aria-hidden="true" />
}

import { File } from "expo-file-system"
import { getDocumentAsync } from "expo-document-picker"
import { AttachmentError, selectedAttachmentMediaType, type SelectedAttachment } from "./attachment-uploads"

export const pickFiles = async (): Promise<ReadonlyArray<SelectedAttachment>> => {
  const result = await getDocumentAsync({
    type: "*/*",
    multiple: true,
    copyToCacheDirectory: true,
  }).catch(() => {
    throw new AttachmentError("Could not open the file picker. Try again.")
  })
  if (result.canceled) return []
  const attachments: SelectedAttachment[] = []
  try {
    for (const asset of result.assets) {
      const file = new File(asset.uri)
      attachments.push({
        uri: asset.uri,
        name: asset.name,
        mediaType: selectedAttachmentMediaType(asset.name, asset.mimeType ?? file.type),
        file,
        release: () => releaseFile(asset.uri),
      })
    }
    return attachments
  } catch {
    result.assets.forEach((asset) => releaseFile(asset.uri))
    throw new AttachmentError("Could not prepare the selected files. Try again.")
  }
}

const releaseFile = (uri: string) => {
  try {
    const file = new File(uri)
    if (file.exists) file.delete()
  } catch {
    // Picker copies are disposable cache files.
  }
}

import { File } from "expo-file-system"
import { launchImageLibraryAsync, UIImagePickerPreferredAssetRepresentationMode } from "expo-image-picker"
import { ImageManipulator, SaveFormat } from "expo-image-manipulator"
import { AttachmentError, type SelectedAttachment } from "./attachment-uploads"

const maxPhotoEdge = 4096

const releaseFile = (uri: string) => {
  try {
    const file = new File(uri)
    if (file.exists) file.delete()
  } catch {
    // A cache file may already have been reclaimed by the OS.
  }
}

export const pickImages = async (limit: number, maxImageBytes: number): Promise<ReadonlyArray<SelectedAttachment>> => {
  if (limit <= 0) throw new AttachmentError("Too many attachments. Remove a file and try again.")
  const result = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    quality: 1,
    // Let iOS copy the original instead of transcoding large camera photos inside the picker.
    preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current,
  }).catch(() => {
    throw new AttachmentError("Could not open the photo library. Check photo access in Settings.")
  })
  if (result.canceled) return []
  const images: SelectedAttachment[] = []
  try {
    for (const asset of result.assets) {
      const original = new File(asset.uri)
      const type = original.type
      const supported = ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(type)
      const resize = Math.max(asset.width, asset.height) > maxPhotoEdge
      const convert = !supported || (type === "image/jpeg" && (resize || original.size > maxImageBytes))
      let file = original
      if (convert) {
        const context = ImageManipulator.manipulate(asset.uri)
        try {
          if (resize) context.resize(asset.width >= asset.height ? { width: maxPhotoEdge } : { height: maxPhotoEdge })
          const rendered = await context.renderAsync()
          try {
            file = new File((await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 })).uri)
          } finally {
            rendered.release()
          }
        } finally {
          context.release()
        }
      }
      const uri = file.uri
      const name = convert
        ? `${(asset.fileName ?? "image").replace(/\.[^.]+$/, "")}.jpg`
        : (asset.fileName ?? file.name)
      images.push({
        uri,
        name,
        mediaType: convert ? "image/jpeg" : type,
        file,
        release: () => {
          releaseFile(uri)
          if (uri !== asset.uri) releaseFile(asset.uri)
        },
      })
    }
    return images
  } catch {
    for (const image of images) image.release()
    for (const asset of result.assets) releaseFile(asset.uri)
    throw new AttachmentError("Could not prepare the selected photos. Try again.")
  }
}

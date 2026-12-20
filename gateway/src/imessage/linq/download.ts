/**
 * Downloads the media of a Linq message from the url in its payload.
 *
 * The url alone grants access, so the request carries no API token. Linq
 * converts HEIC, HEIF and TIFF photos to JPEG before they reach us.
 */
import {
  finalizeDownloadedAttachment,
  readLimitedAttachmentResponse,
} from "../../attachments/download.js";
import type {
  DownloadedAttachment,
  IngestibleAttachment,
} from "../../attachments/ingest.js";
import { fetchImpl } from "../../fetch.js";

const DOWNLOAD_TIMEOUT_MS = 30_000;

export async function downloadLinqFile(
  attachment: IngestibleAttachment,
  maxBytes: number,
): Promise<DownloadedAttachment> {
  const name = attachment.fileName ?? "imessage_file";
  const response = await fetchImpl(attachment.fileId, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to download Linq file ${name}: ${response.status} ${response.statusText}`,
    );
  }
  return finalizeDownloadedAttachment(
    await readLimitedAttachmentResponse(response, maxBytes, name),
    {
      attachmentId: name,
      mimeTypeCandidatesBeforeDetection: [attachment.mimeType],
      responseContentType: response.headers.get("Content-Type"),
      filename: attachment.fileName,
      fallbackFilename: () => name,
    },
  );
}

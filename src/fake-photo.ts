import type { CatalogPhoto } from "./safelight";

/** A catalogue photo for tests: the fields given, the rest empty. */
export function fakePhoto(fields: Pick<CatalogPhoto, "id"> & Partial<CatalogPhoto>): CatalogPhoto {
  return {
    filename: "",
    relPath: "",
    folder: "",
    directoryHandle: null,
    fileHandle: null,
    thumbnailBlob: null,
    thumbnailUrl: null,
    width: 0,
    height: 0,
    fileSize: 0,
    mimeType: "",
    rating: 0,
    colorLabel: "none",
    flag: "none",
    rotation: 0,
    keywords: [],
    dateCreated: 0,
    dateImported: 0,
    exif: {},
    ...fields,
  };
}

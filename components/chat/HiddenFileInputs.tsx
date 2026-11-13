"use client";
import React from "react";
import type { UploadKind } from "./uploads";

/**
 * The three `<input type="file">` elements the attach menu drives.
 *
 * They were three copies of the same twenty lines inside `ChatWindow`, which is
 * the sort of markup that has no design and no behaviour to speak of but still
 * pushes a conversation pane past its line budget. Here they are one component
 * with the differences (accept, kind) spelled as data.
 *
 * Each clears its own value after a pick: without that, choosing the same file
 * twice in a row fires no change event, and the second attempt looks like the
 * app ignoring the user.
 */
export function HiddenFileInputs({
  imageInputRef,
  docInputRef,
  musicInputRef,
  onFiles,
}: {
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  docInputRef: React.RefObject<HTMLInputElement | null>;
  musicInputRef: React.RefObject<HTMLInputElement | null>;
  onFiles: (files: File[], kind?: UploadKind) => void | Promise<void>;
}) {
  const wire = (ref: React.RefObject<HTMLInputElement | null>, accept?: string, kind?: UploadKind) => (
    <input
      ref={ref}
      type="file"
      accept={accept}
      multiple
      hidden
      onChange={(e) => {
        const files = e.target.files;
        if (files && files.length) void onFiles(Array.from(files), kind);
        e.target.value = "";
      }}
    />
  );

  return (
    <>
      {wire(imageInputRef, "image/*,video/*")}
      {wire(docInputRef)}
      {wire(musicInputRef, "audio/*", "audio")}
    </>
  );
}

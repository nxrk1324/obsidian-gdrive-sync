// Google Drive REST client (drive.file scope).
// Credentials come from plugin settings (user's own Google Cloud project);
// nothing secret is hard-coded here.
import type { Manifest } from "./engine";
import { flattenPath, MANIFEST_NAME, type RemoteFileMeta, type StorageProvider } from "./provider";
import {
  bytesBody,
  formBody,
  isOkStatus,
  parseJson,
  type HttpFn,
  type HttpRequest,
  type HttpResponse,
} from "./http";

export interface DriveCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** Drive folder id that holds the vault mirror; created on first sync if empty. */
  folderId: string;
  folderName: string;
}


// Multipart upload is only suitable for small files (Drive API guidance:
// under 5MB). Anything larger goes through a resumable session, chunked
// in multiples of 256KB as the API requires.
const MULTIPART_LIMIT = 4 * 1024 * 1024;
const RESUMABLE_CHUNK = 8 * 1024 * 1024;

export class DriveRemoteStore implements StorageProvider {
  readonly kind = "google-drive" as const;
  private accessToken: string | null = null;
  private tokenExpiry = 0;

  constructor(
    private creds: DriveCredentials,
    private httpFn: HttpFn,
    private onFolderCreated?: (folderId: string) => Promise<void>,
  ) {}

  private async token(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiry) return this.accessToken;
    const res = await this.httpFn({
      url: "https://oauth2.googleapis.com/token",
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: formBody({
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
        refresh_token: this.creds.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!isOkStatus(res.status)) throw new Error(`token refresh failed: ${res.status}`);
    const json = res.json<{ access_token: string; expires_in: number }>();
    this.accessToken = json.access_token;
    this.tokenExpiry = Date.now() + (json.expires_in - 60) * 1000;
    return this.accessToken;
  }

  private async api(
    path: string,
    init: Omit<HttpRequest, "url"> = {},
  ): Promise<HttpResponse> {
    const res = await this.httpFn({
      url: `https://www.googleapis.com/${path}`,
      ...init,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        ...(init.headers ?? {}),
      },
    });
    if (!isOkStatus(res.status)) throw new Error(`Drive API ${path}: ${res.status}`);
    return res;
  }

  private async ensureFolder(): Promise<string> {
    if (this.creds.folderId) return this.creds.folderId;
    const res = await this.api("drive/v3/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: this.creds.folderName || "Obsidian Vault Sync",
        mimeType: "application/vnd.google-apps.folder",
      }),
    });
    const json = res.json<{ id: string }>();
    this.creds.folderId = json.id;
    await this.onFolderCreated?.(json.id);
    return json.id;
  }

  private async findManifestId(): Promise<string | null> {
    const folderId = await this.ensureFolder();
    const q = encodeURIComponent(
      `'${folderId}' in parents and name='${MANIFEST_NAME}' and trashed=false`,
    );
    const res = await this.api(`drive/v3/files?q=${q}&fields=files(id)`);
    const json = res.json<{ files: { id: string }[] }>();
    return json.files[0]?.id ?? null;
  }

  async getManifest(): Promise<Manifest | null> {
    const id = await this.findManifestId();
    if (!id) return null;
    const data = await this.download(id);
    return parseJson<Manifest>(new TextDecoder().decode(data));
  }

  async putManifest(m: Manifest): Promise<void> {
    const data = new TextEncoder().encode(JSON.stringify(m));
    const existing = await this.findManifestId();
    await this.uploadRaw(MANIFEST_NAME, data, existing ?? undefined);
  }

  private async uploadRaw(
    name: string,
    data: Uint8Array,
    existingId?: string,
    vaultPath?: string,
  ): Promise<string> {
    const folderId = await this.ensureFolder();
    const metadata: Record<string, unknown> = existingId
      ? { name }
      : { name, parents: [folderId] };
    if (vaultPath) metadata.appProperties = { vaultPath };
    if (data.length > MULTIPART_LIMIT) {
      return this.uploadResumable(metadata, data, existingId);
    }
    const boundary = `----gdrive-sync-${Date.now()}`;
    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.length + data.length + tail.length);
    body.set(head, 0);
    body.set(data, head.length);
    body.set(tail, head.length + data.length);
    const url = existingId
      ? `upload/drive/v3/files/${existingId}?uploadType=multipart`
      : `upload/drive/v3/files?uploadType=multipart`;
    const res = await this.api(url, {
      method: existingId ? "PATCH" : "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: bytesBody(body),
    });
    const json = res.json<{ id: string }>();
    return json.id;
  }

  /** Resumable upload for large files (images, PDFs). Chunks of 8MiB;
   *  a 308 response carries the byte range Drive actually received, so
   *  we resume from there instead of assuming the whole chunk landed.
   *  Transient 5xx/network failures retry the same chunk up to 3 times;
   *  the journal in the engine still guards the overall sync. */
  private async uploadResumable(
    metadata: Record<string, unknown>,
    data: Uint8Array,
    existingId?: string,
  ): Promise<string> {
    const startUrl = existingId
      ? `upload/drive/v3/files/${existingId}?uploadType=resumable`
      : `upload/drive/v3/files?uploadType=resumable`;
    const start = await this.api(startUrl, {
      method: existingId ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/octet-stream",
        "X-Upload-Content-Length": String(data.length),
      },
      body: JSON.stringify(metadata),
    });
    const sessionUri = start.header("Location");
    if (!sessionUri) throw new Error("Drive resumable upload: no session URI");
    let offset = 0;
    while (offset < data.length) {
      const end = Math.min(offset + RESUMABLE_CHUNK, data.length);
      let res: HttpResponse | null = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          res = await this.httpFn({
            url: sessionUri,
            method: "PUT",
            headers: {
              "Content-Length": String(end - offset),
              "Content-Range": `bytes ${offset}-${end - 1}/${data.length}`,
            },
            body: bytesBody(data.subarray(offset, end)),
          });
        } catch (e) {
          if (attempt === 3) throw e;
          continue;
        }
        if (res.status < 500 || attempt === 3) break;
      }
      if (!res) throw new Error("Drive resumable upload: no response");
      if (res.status === 200 || res.status === 201) {
        return res.json<{ id: string }>().id;
      }
      if (res.status !== 308) {
        throw new Error(`Drive resumable upload: ${res.status}`);
      }
      const range = res.header("Range"); // e.g. "bytes=0-8388607"
      const received = range ? Number(range.split("-")[1]) : NaN;
      offset = Number.isFinite(received) ? received + 1 : end;
    }
    throw new Error("Drive resumable upload: finished without file id");
  }

  async upload(
    path: string,
    data: Uint8Array,
    existingId?: string,
  ): Promise<string> {
    // Flatten vault path into the file name to keep one Drive folder;
    // the real path is preserved in appProperties + the manifest.
    const flat = flattenPath(path);
    return this.uploadRaw(flat, data, existingId, path);
  }

  private odSyncFolderId: string | null = null;
  /** Find-or-create the "OD Sync" folder that holds shared actor files,
   *  so they never scatter across the Drive home page. */
  async ensureOdSyncFolder(): Promise<string> {
    if (this.odSyncFolderId) return this.odSyncFolderId;
    const q = encodeURIComponent("name='OD Sync' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const found = await this.api(`drive/v3/files?q=${q}&fields=files(id)`);
    const existing = found.json<{ files: { id: string }[] }>().files[0]?.id;
    if (existing) { this.odSyncFolderId = existing; return existing; }
    const res = await this.api("drive/v3/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "OD Sync", mimeType: "application/vnd.google-apps.folder" }),
    });
    this.odSyncFolderId = res.json<{ id: string }>().id;
    return this.odSyncFolderId;
  }

  /** Move an existing actor file into the OD Sync folder (id unchanged,
   *  sharing/Picker authorization unaffected). No-op if already there. */
  async fileActorInOdSyncFolder(id: string): Promise<void> {
    const folderId = await this.ensureOdSyncFolder();
    const meta = await this.api(`drive/v3/files/${id}?fields=parents`);
    const parents = meta.json<{ parents?: string[] }>().parents ?? [];
    if (parents.includes(folderId)) return;
    const remove = parents.length ? `&removeParents=${parents.join(",")}` : "";
    await this.api(`drive/v3/files/${id}?addParents=${folderId}${remove}`, { method: "PATCH" });
  }

  /** Shared mode: create actor file inside the OD Sync folder. */
  async createStandalone(name: string, data: Uint8Array): Promise<string> {
    const folderId = await this.ensureOdSyncFolder();
    const boundary = `----od-sync-actor-${Date.now()}`;
    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folderId] })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.length + data.length + tail.length);
    body.set(head, 0); body.set(data, head.length); body.set(tail, head.length + data.length);
    const res = await this.api("upload/drive/v3/files?uploadType=multipart", {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: bytesBody(body),
    });
    return res.json<{ id: string }>().id;
  }

  /** Shared mode: overwrite actor file in place; fileId never changes. */
  async updateStandalone(id: string, data: Uint8Array): Promise<void> {
    const res = await this.api(`upload/drive/v3/files/${id}?uploadType=media`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: bytesBody(data),
    });
    void res;
  }

  async shareFile(id: string, email: string): Promise<void> {
    await this.api(`drive/v3/files/${id}/permissions?sendNotificationEmail=false`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "user", role: "writer", emailAddress: email }),
    });
  }

  async download(driveId: string): Promise<Uint8Array> {
    const res = await this.api(`drive/v3/files/${driveId}?alt=media`);
    return new Uint8Array(res.arrayBuffer);
  }

  async delete(driveId: string): Promise<void> {
    await this.api(`drive/v3/files/${driveId}`, { method: "DELETE" });
  }

  async list(): Promise<RemoteFileMeta[]> {
    const folderId = await this.ensureFolder();
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const res = await this.api(
      `drive/v3/files?q=${q}&fields=files(id,name,size,modifiedTime)&pageSize=1000`,
    );
    const json = res.json<{
      files: { id: string; name: string; size?: string; modifiedTime?: string }[];
    }>();
    return json.files.map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size ? Number(f.size) : undefined,
      modifiedAt: f.modifiedTime,
    }));
  }

  async metadata(driveId: string): Promise<RemoteFileMeta | null> {
    try {
      const res = await this.api(
        `drive/v3/files/${driveId}?fields=id,name,size,modifiedTime`,
      );
      const f = res.json<{
        id: string; name: string; size?: string; modifiedTime?: string;
      }>();
      return {
        id: f.id,
        name: f.name,
        size: f.size ? Number(f.size) : undefined,
        modifiedAt: f.modifiedTime,
      };
    } catch {
      return null;
    }
  }
}

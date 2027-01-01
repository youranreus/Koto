export interface HtmlResource {
  path: string;
  mimeType: string;
  base64: string;
}

export interface HtmlPreview {
  title: string;
  html: string;
  entry?: string;
  resources?: HtmlResource[];
  height?: number;
}

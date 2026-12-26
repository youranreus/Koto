import mdx from "@next/mdx";
export default mdx()({
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  devIndicators: false,
  transpilePackages: ["@koto/design-tokens"],
});

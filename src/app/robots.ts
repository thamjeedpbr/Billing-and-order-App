import type { MetadataRoute } from "next";

/**
 * erp.quikpair.com is the application, not the marketing site (that lives at www.quikpair.com/erp/).
 * Search engines may read only the sign-in page and the public download page; the app itself, the
 * installer short links (/download/windows, /mac, /android redirect straight to a release file) and the
 * API stay closed. A robots block is used here instead of noindex on purpose: a page Google may not
 * fetch cannot show it a noindex, so the two must not be mixed on the same URL.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      // Google and Bing pick the longest matching rule, so these beat "Disallow: /".
      allow: ["/$", "/login", "/download$"],
      disallow: ["/", "/download/"],
    },
  };
}

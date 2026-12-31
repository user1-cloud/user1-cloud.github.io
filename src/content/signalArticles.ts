/**
 * Shared article shapes for the homepage signal gallery and terrain generator.
 * Data now lives in the `articles` / `articlesEn` content collections
 * (`src/content/articles/`), queried through `@/lib/articles`.
 */

export interface SignalSection {
  heading: string;
  text: string;
}

export interface SignalArticle {
  id: string;
  /** Localized display title / excerpt for the current route locale. */
  title: string;
  excerpt: string;
  createdAt: string;
  /** Canonical tags / sections (Chinese record). */
  tags: string[];
  sections: SignalSection[];
  href: string;
  /** Canonical terrain payload — stable across locales. */
  terrain: {
    id: string;
    title: string;
    tags: readonly string[];
    excerpt: string;
    sections: readonly SignalSection[];
  };
}

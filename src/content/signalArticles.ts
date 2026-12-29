/**
 * Shared article shapes for the homepage signal gallery and terrain generator.
 * Data now lives in the `articles` content collection (`src/content/articles/`),
 * queried through `@/lib/articles`.
 */

export interface SignalSection {
  heading: string;
  text: string;
}

export interface SignalArticle {
  id: string;
  title: string;
  titleEn: string;
  excerpt: string;
  excerptEn: string;
  createdAt: string;
  tags: string[];
  sections: SignalSection[];
  href: string;
}

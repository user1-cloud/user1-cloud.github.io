---
title: 'A First Look at AI — History, LLMs and Diffusion Models'
description: 'Why did the word "AI" only go mainstream after 2022? Four generations of AI, the two main lines of LLM and diffusion models, and which human work is really at risk.'
tags: ['AI', 'LLM', 'Diffusion Models', 'Transformer', 'Essay']
dir1: 'Artificial Intelligence'
dir2: 'Primer'
---

At the end of 2022, ChatGPT burst onto the scene. Some called it the starting point of AGI; others dismissed it as yet another bubble. Four years on, the bubble thesis has clearly lost — whether it marks the start of AGI is still hard to say, but in some domains AI is already performing far beyond even the most optimistic estimates of that time.

On November 20, 2026, the Anthropic mathematician Levent Alpöge announced that, working with Claude, he had found a proof of the Riemann hypothesis that had eluded mathematics for 167 years — along the way settling the generalized Riemann hypothesis too, and releasing some 17 million lines of Lean code, joking that expanded into human-readable text it would run past 250,000 pages. The next day, the Lean and Mathlib communities issued a joint statement confirming that the formal statement was indeed the Riemann hypothesis and that the proof had passed verification. In December, OpenAI published a proof of the extended Riemann hypothesis covering all number fields. Calling what AI did to a mathematical conjecture a "brutal massacre" is no exaggeration — something mathematicians had wrestled with for 167 years was simply taken down like that.

## A Strange Phenomenon

And yet there is a strange phenomenon. The concept of AI was proposed back in the middle of the last century — in 1950 Turing asked "Can machines think?", and in 1956 the Dartmouth workshop formally gave it the name "Artificial Intelligence". AI products had long since blended into everyday life: recommendation algorithms, voice assistants, input-method suggestions, beauty filters — which of these is not AI? And yet the label "AI" seems to have come into wide use only after LLMs and diffusion models took off. We used to call them "algorithmic recommendations" or "smart beautification"; now we all call them AI. Why?

To answer that, it helps to look at what technologies the AI of each era actually used, and what problems it was solving.

## Four Generations of AI

**Symbolic AI (1950s–1980s): intelligence = executing logic and rules.** The mainstream idea then was that human intelligence is, at bottom, symbol manipulation: write knowledge down as rules and let the machine derive from them. Expert systems and theorem provers were the representatives. The problem was that the rules had to be written by hand one by one; the world is too complex to write them all down, and the moment a situation fell outside the rules, the system was exposed on the spot.

**Statistical learning and classical machine learning (1990s–2000s): intelligence = inducing patterns from data.** Instead of writing rules, feed it data and let the algorithm find the regularities: support vector machines, decision trees, Bayesian classifiers… But "which features to feed it" still had to be designed by hand, and the ceiling was capped by human prior knowledge.

**Deep learning (2010s): intelligence = automatically extracting hierarchical features.** Even feature engineering was handed to the network: shallow layers learn edges, deep layers learn shapes. The representative is the convolutional neural network.

**Large models and foundation models (2020s–present): intelligence = prediction and generation, heading toward generality.** One model, massive data, one unified objective — without changing the architecture it can translate, write code, write essays and draw pictures.

## Why Only Now

Back to the question at the start: the concept of AI has existed for seventy years, so why did the word only become popular now?

My view is this: it is not that AI suddenly appeared, but that AI stepped onto the stage for the first time. Those earlier things were of course AI, but either they hid behind products as components — recommendation algorithms, speech recognition, risk-control models, where what the user saw was just "this app understands me pretty well"; or they were only responsible for judgement — is there a cat in this picture, is this road congested — after which a human still had to make the call. Each had its own professional name: machine learning, deep learning, computer vision, natural language processing. "AI" was more like a discipline name, a vision, and thanks to several AI winters it even carried a hint of "the boy who cried wolf", so practitioners were reluctant to use it. And the field has an old habit: once a technology works well enough to be taken for granted, people stop calling it AI — OCR and handwriting recognition used to count as AI, and now they are just "a feature".

After 2022 things changed. ChatGPT could hand over a finished product directly in natural language — a paragraph, an article, a piece of code; the same model could do anything. Stable Diffusion and Midjourney put "say a sentence, get a picture" in front of everyone. For the first time ordinary people were not "using an AI feature" but talking directly to something and making requests of it. When something can understand human language, do work for you, and do almost anything, people need a collective name for it again — and by the way, merchants and the media finally found a handy label to stick on everything.

## LLMs and Diffusion Models

What we discuss most today is generative AI. Counting by use there is a long list — chat and writing, image generation, video generation, voice and music, coding — but stripped down to the technical base, the mainstream comes down to two lines: **LLMs (autoregressive models)** and **diffusion models**. The rest — multimodal assistants, agents, all kinds of AI tools — are basically these two lines with different shells and pipelines, or a splice of the two.

First, how each of them runs.

**An LLM** does essentially one thing: predict the next token given what came before, append it, predict the next one again, popping out text character by character. The Transformer of 2017 gave it its skeleton, GPT-3 in 2020 proved that scale can pile up into capability ("emergence"), and ChatGPT in 2022 pushed it in front of everyone. GPT, Claude, Gemini and DeepSeek all follow this path.

**Diffusion models** take another route: during training, an image is gradually noised until it becomes pure noise, and the model learns to denoise it step by step in reverse; during generation, starting from pure noise, it iteratively denoises, and the image emerges in the process. DDPM in 2020 set down the framework, latent diffusion in 2022 (the Stable Diffusion branch) made it run on consumer graphics cards, and later DiT swapped the backbone for a Transformer too, which brought us today's video and high-quality image generation.

What needs separating out is the **Transformer**: it is not a third kind of model but an architecture. It is the base of LLMs; diffusion models originally used U-Net and in recent years have begun using it too, but that is swapping a part, not a category. Also, don't think diffusion models can only draw pictures — they can generate music, sound effects, video, 3D models, even text (diffusion language models, rare for now, but they do exist).

## Draw It Directly, or Let Code Draw It

So when it comes to "making the machine produce a picture", how do diffusion models and LLMs differ?

A diffusion model **generates directly**: pixels surface on their own, with no step in between that a human can read as an instruction. It skips complex actions, and the price is precisely that there are no actions — generation leaves behind no replayable "intermediate state". It comes out of multi-step denoising, but that denoising trajectory is not a construction plan a human can edit; if a step goes crooked, there is no fix other than drawing again. Working with a diffusion model is, in essence, gacha.

An LLM can only talk. To produce an image it first has to translate words into code: SVG, HTML Canvas, Python plotting, Manim animation, Blender scripts… The upside is that the whole process is readable, editable and reproducible — change a parameter and rerun it; it is well suited to geometrically regular things like icons and diagrams. The downside is also obvious: its aesthetics are "linguistic" — it knows the "Tyndall effect", and from that knows how that beam of light should be computed on pixels, yet it cannot build the whole directly in its "mind". So it cannot directly produce the photo-level texture of a diffusion model. Then again, maybe that is only a matter of time. At the same time it can also model with code and make code-driven videos.

## When the Two Are Chained Together

Chaining an LLM and a diffusion model together is quite mature now: the LLM understands the request and expands or rewrites the prompt, the diffusion model makes the image. But this pipeline brings its own problems. An LLM's aesthetics and spatial logic are both weak; it writes prompts basically by following some skill's template, and does not really understand what kind of description a diffusion model feeds on. It often treats the other side as a "painter", telling it "draw a plane tree here, sprinkle some sunlight there", rather than talking to an AI. Images are cheap per unit, so a bad draw can simply be redrawn and iterated by quantity; video, though, is not something you can afford to redraw over and over. Given the current level of mainstream AI, letting AI write prompts with no human review and shipping the result does not seem like a good practice to me.

## Who Will Really Be Replaced

One more point: the way LLMs think is already becoming less and less human-like. So I think that, given the current direction of LLM development, it is unlikely to replace certain kinds of human work — literary and AIGC creation, divergent thinking, humour, and so on.

Back then, when people saw AI's powerful language ability, it was widely assumed that the humanities were done for. Now it looks like "eight-legged essay" style work really is done for; but top-tier literary creation is beyond AI, and it is not where AI is heading either. Instead it is the peaks of the sciences that are about to be occupied by AI, especially purely theoretical subjects like mathematics. The reason is not mysterious: the cost of checking a mathematical answer is extremely low — right is right, wrong is wrong — and it can be translated into Lean for a compiler to examine line by line; that is how the Riemann hypothesis proof passed verification, even though, conversely, no human has been able to read it through to this day. The quality of literature, by contrast, is judged by standards held in human hands; there is no compiler to check it.

So what is really being replaced has never been "the humanities" or "the sciences", but the parts that can be written down as standard procedures and whose results can be checked at low cost. And human creativity is precisely what is hardest to judge by a set of standards.

## References

- [Caixin Weekly: "Mathematicians' Crisis, Mathematics' Opportunity" (2026-12-25, the story of the Riemann hypothesis proof)](https://weekly.caixin.com/2026-12-25/102518993.html)
- [Tsinghua University: "Shing-Tung Yau: 'Mathematics Has Entered a New Era' — Three Mathematicians Respond to AI-Assisted Proof of the Riemann Hypothesis" (including details on the 17 million lines of Lean, 250,000 pages, and the joint verification statement)](https://www.tsinghua.edu.cn/info/1182/129535.htm)
- [Plus Magazine: Jack Thorne on the proof of the Riemann hypothesis](https://plus.maths.org/jack-thorne-proof-riemann-hypothesis)
- [36Kr: "Upgraded Riemann Hypothesis Proved by AI! OpenAI Drops 12 Papers Aimed at the Holy Grail of Mathematics" (December, OpenAI's extended Riemann hypothesis)](https://36kr.com/p/4109996474893827)

> Contains AI-assisted creative content

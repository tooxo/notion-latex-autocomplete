import {KatexFunction} from "./constants";
import katex from "katex";

enum MatchMethod {
    PREFIX,
    SUBSTRING,
    CAMEL_CASE,
}

const KATEX_CACHE = new Map<KatexFunction, string>();
const KATEX_SCALING_CACHE = new Map<KatexFunction, number>();

function katexRenderCached(fun: KatexFunction): string {
    if (KATEX_CACHE.has(fun)) {
        return KATEX_CACHE.get(fun)!;
    }
    const rendered = katex.renderToString(fun.render(), {throwOnError: true, output: "html"});
    KATEX_CACHE.set(fun, rendered);
    return rendered;
}

export class Completion {
    fun: KatexFunction;
    matchMethod: MatchMethod;
    matchBegin: number;
    score: number;

    constructor(fun: KatexFunction, matchMethod: MatchMethod, matchBegin: number, score: number) {
        this.fun = fun;
        this.matchMethod = matchMethod;
        this.matchBegin = matchBegin;
        this.score = score;
    }

    private renderNameTag(query: string): HTMLSpanElement {
        const nameElement = document.createElement("span");
        nameElement.classList.add("name");
        const string = this.fun.string();

        const texts: string[] = [];
        const highlights: boolean[] = [];

        switch (this.matchMethod) {
            case MatchMethod.PREFIX:
            case MatchMethod.SUBSTRING: {
                const before = string.slice(0, this.matchBegin);
                const highlight = string.slice(this.matchBegin, this.matchBegin + query.length - 1);
                const after = string.slice(this.matchBegin + query.length - 1);

                texts.push(before, highlight, after);
                highlights.push(false, true, false);

                break;
            }
            case MatchMethod.CAMEL_CASE: {
                break;
            }
        }

        for (let i = 0; i < texts.length; i++) {
            const span = document.createElement("span");
            if (highlights[i]) span.classList.add("highlight");
            span.innerText = texts[i];
            nameElement.appendChild(span);
        }

        return nameElement;
    }

    renderInto(parentElement: Node, query: string): HTMLParagraphElement {
        const element = document.createElement("p");
        const nameElement = this.renderNameTag(query);

        parentElement.appendChild(element);

        const span_elem = document.createElement("span");
        span_elem.classList.add("name");

        let katex_elem: HTMLElement | undefined;
        try {
            element.innerHTML = katexRenderCached(this.fun);
            katex_elem = element.getElementsByClassName("katex").item(0)! as HTMLElement;

            if (KATEX_SCALING_CACHE.has(this.fun))
                katex_elem.setAttribute("style", "transform: scale(" + KATEX_SCALING_CACHE.get(this.fun)! + ");");
            else
                requestAnimationFrame(
                    () => setTimeout(
                        () => {
                            const wanted_height = katex_elem!.scrollHeight;
                            const height = katex_elem!.getBoundingClientRect().height;

                            // prevent overflow by scaling down
                            if (Math.abs(wanted_height - height) > 1) {
                                // too far apart, scale

                                const scale = height / wanted_height;
                                katex_elem!.setAttribute("style", "transform: scale(" + scale + ");");

                                KATEX_SCALING_CACHE.set(this.fun, scale);
                            }

                        }, 0
                    )
                );
        } catch (err) {
            katex_elem = document.createElement("span");
            element.appendChild(katex_elem);
        }
        element.insertBefore(nameElement, katex_elem);

        return element;
    }
}

export class MatcherAndRanker {
    allFunctions: KatexFunction[];
    lastAcceptedCompletions: KatexFunction[];

    constructor(allFunctions: KatexFunction[], lastAcceptedCompletions: KatexFunction[]) {
        this.allFunctions = allFunctions;
        this.lastAcceptedCompletions = lastAcceptedCompletions;
    }

    getCompletions(_query: string): Completion[] {
        const query = _query.slice(1);
        const lowerCaseQuery = query.toLowerCase();
        const matches: Completion[] = [];
        for (const fun of this.allFunctions) {
            const funString = fun.string().slice(1); // slice the leading slash
            const lowerCaseFunString = funString.toLowerCase();

            let caseMatched = false;
            let idx = funString.indexOf(query);
            if (idx !== -1) {
                caseMatched = true;
            } else {
                idx = lowerCaseFunString.indexOf(lowerCaseQuery);
            }


            const scoreLastAccepted = -5 * (this.lastAcceptedCompletions.includes(fun) ? 1 : 0);
            if (idx !== -1) {
                const matchMethod = idx === 0 ? MatchMethod.PREFIX : MatchMethod.SUBSTRING;
                const scoreFactorMethod = matchMethod === MatchMethod.PREFIX ? 0.5 : 1
                const scoreFactorCaseMatch = caseMatched ? 0.9 : 1
                const exactMatch = idx === 0 && query.length === funString.length;
                const scoreExactMatch = exactMatch ? -10 : 1;

                matches.push(new Completion(fun, matchMethod, idx + 1, scoreFactorMethod * scoreFactorCaseMatch * (lowerCaseFunString.length - lowerCaseQuery.length) + scoreLastAccepted + scoreExactMatch));
            }

            // todo: camel case matching
        }

        return matches.sort((a, b) => a.score - b.score);
    }
}

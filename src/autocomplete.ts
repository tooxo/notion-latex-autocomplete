"use strict"
import {findElementBeforePosition, getCursorPosition, setCursorPosition} from "./contextless"
import {printPrettier} from "prettier-plugin-latex/standalone.js";

import {all_functions, KatexFunction} from "./constants";
import {Completion, MatcherAndRanker} from "./matcher_and_ranker";
import {KVStore} from "./kv_store/kv_store";

class JumpPoint {
    target: Node;
    offset: number;

    constructor(target: Node, offset: number) {
        this.target = target;
        this.offset = offset;
    }
}

class AutoCompleteState {
    active = false;
    allCompletions = all_functions

    partial: string | null = null
    currentlyFittingCompletions: Completion[] = []
    currentlySelected = 0

    jumpPoints: JumpPoint[] = []

    lastAcceptedCompletions: KatexFunction[] = []
}

class AttachedEquationField {
    state: AutoCompleteState = new AutoCompleteState();

    equation_field: HTMLElement;
    resizable_element: HTMLElement | null;

    observer = new StoringResizeObserver("resizable-element");


    completionsDiv: HTMLDivElement;

    close() {
        this.completionsDiv.style.display = "none";
        this.state = new AutoCompleteState();
    }

    constructor(element: HTMLElement) {
        this.completionsDiv = document.createElement("div")
        this.completionsDiv.id = "completions";

        this.equation_field = element;
        this.resizable_element = element.parentElement?.parentElement ?? null;

        this.addCallbacks();
        this.addMutationObserver();
        this.updateCompletionList();
    }

    autoFormatEnabled: boolean = true;

    incrementCompletionList(increment: number) {
        const border = this.state.currentlySelected === 0 || this.state.currentlySelected === this.state.currentlyFittingCompletions.length - 1;
        let newPosition = this.state.currentlySelected + increment;
        if (!border)
            newPosition = Math.max(Math.min(newPosition, this.state.currentlyFittingCompletions.length - 1), 0);

        if (newPosition < 0) {
            newPosition = this.state.currentlyFittingCompletions.length - 1;
        }
        if (newPosition >= this.state.currentlyFittingCompletions.length) {
            newPosition = 0;
        }
        this.selectElement(newPosition, true);
    }

    keyDownEvent(e: KeyboardEvent) {
        // rudimentary debounce
        this.autoFormatEnabled = this.autoFormatEnabled || (e.key !== "k" && e.key !== "j");

        switch (e.key) {
            case '\\':
                this.state.active = true
                console.log("+ complete active")
                break
            case " ":
                if (e.ctrlKey) {
                    this.state.active = this.getPartial() !== null;
                } else {
                    this.state.active = false;
                }
                this.updateCompletionList(true);

                break
            case "{":
            case "[":
            case "(": {
                const bracket_counterpart_map = new Map([["{", "}"], ["[", "]"], ["(", ")"]]);

                const numRange = window.getSelection()?.rangeCount;
                if (!this.state.active && window.getSelection() !== null && numRange) {
                    const range = window.getSelection()!.getRangeAt(0);
                    if (!range.collapsed) {
                        // check if something is selected
                        const sel = window.getSelection()!;

                        const open = document.createTextNode(e.key);
                        const close = document.createTextNode(bracket_counterpart_map.get(e.key)!);

                        const startRange = range.cloneRange();
                        startRange.insertNode(open);
                        startRange.collapse(false);
                        startRange.insertNode(close);

                        range.setStartAfter(open);
                        range.setEndBefore(close);

                        sel.removeAllRanges();
                        sel.addRange(range);

                        e.preventDefault();

                        this.equation_field.dispatchEvent(new InputEvent("input", {bubbles: true}));
                    }
                }

                break
            }
            case "Tab":
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                if (!this.state.active && this.state.jumpPoints.length > 0) {
                    this.jumpToNextJumpPoint()
                } else if (this.state.active) {
                    if (this.state.currentlyFittingCompletions.length === 0) {
                        return
                    }
                    this.acceptAutocompletion()
                } else {
                    console.log("not active and no jump")
                    break
                }
                break
            case "ArrowDown":
                if (!this.state.active) {
                    return;
                }

                e.preventDefault()
                this.incrementCompletionList(1);
                break
            case "ArrowUp":
                if (!this.state.active) {
                    return;
                }
                e.preventDefault()

                this.incrementCompletionList(-1);
                break
            case "PageUp": {
                if (!this.state.active) {
                    return;
                }

                e.preventDefault()
                this.incrementCompletionList(-10);
                break;
            }
            case "PageDown": {
                if (!this.state.active) {
                    return;
                }

                e.preventDefault()
                this.incrementCompletionList(10);
                break;
            }
            case 'k':
            case 'j':
                if (e.altKey && e.ctrlKey && !e.shiftKey && this.autoFormatEnabled) {
                    // CTRL + ALT + K formats the field

                    printPrettier(
                        this.equation_field.innerText,
                        {
                            tabWidth: 2,
                            useTabs: false,
                            printWidth: 60,
                        }
                    ).then(
                        (response: string) => {
                            console.log(this.equation_field.innerText, response);

                            if (this.equation_field.innerText !== response) {
                                this.equation_field.innerText = response;
                                this.equation_field.dispatchEvent(new InputEvent("input", {bubbles: true}));
                            }
                        },
                    ).catch(e => console.error("error running prettier", e));

                    this.autoFormatEnabled = false;
                    e.preventDefault();
                }
                break
        }
    }

    _last_input: string | null = null;

    inputEvent(e: InputEvent) {
        this.updateCompletionList();

        const cursor_position = getCursorPosition();

        if (this._last_input !== null) {
            const _l_diff = (e.target! as HTMLElement).innerText.length - this._last_input.length;

            if (_l_diff !== 0) {
                this.state.jumpPoints = this.state.jumpPoints.map((v) => {
                    if (v.offset >= cursor_position - _l_diff) {
                        return new JumpPoint(v.target, v.offset + _l_diff);
                    }
                    return v
                })
            }
        }
        this._last_input = (e.target! as HTMLElement).innerText;
    }

    parkingLot: HTMLElement[] = [];

    addMutationObserver() {
        const mutationObserver = new MutationObserver(
            (mutations, _) => {
                for (const mutation of mutations) {
                    if (mutation.type !== "childList") {
                        continue;
                    }

                    const added = Array.from(mutation.addedNodes) as HTMLElement[];
                    let removed = Array.from(mutation.removedNodes) as HTMLElement[];

                    if (added.length > 0) {
                        if (added[added.length - 1].innerText === "") {
                            console.log("child (add temp skip)")
                            this.parkingLot = removed
                            continue;
                        }
                    }
                    if (removed.length > 0) {
                        if (removed[removed.length - 1].innerText === "") {
                            console.log("child (rem temp skip)")
                            removed = this.parkingLot
                        }
                    } else {
                        continue;
                    }

                    if (added.length !== removed.length) {
                        let i = 0;

                        for (; i < Math.min(removed.length); i++) {
                            if (added[i] === undefined) return

                            if (added[i].innerText !== removed[i].innerText) {
                                break
                            }
                        }

                        const jumpPointsToRemove = [];

                        for (const jp of this.state.jumpPoints) {
                            if ((added as Node[]).includes(jp.target) || (Array.from(this.equation_field.childNodes) as Node[]).includes(jp.target)) {
                                continue;
                            }

                            const oldIndex = (removed as Node[]).indexOf(jp.target);
                            if (oldIndex === -1) {
                                jumpPointsToRemove.push(jp)
                                continue
                            }

                            if (oldIndex < i) {
                                this.state.jumpPoints[this.state.jumpPoints.indexOf(jp)] = new JumpPoint(added[oldIndex], jp.offset);
                            } else {
                                if (added[oldIndex + added.length - removed.length] === undefined) {
                                    debugger
                                }
                                this.state.jumpPoints[this.state.jumpPoints.indexOf(jp)] = new JumpPoint(added[oldIndex + added.length - removed.length], jp.offset);
                            }
                        }

                        for (const jp of jumpPointsToRemove) {
                            this.state.jumpPoints.splice(this.state.jumpPoints.indexOf(jp), 1)
                        }
                    } else {
                        for (const currentJumpPoint of this.state.jumpPoints) {
                            if ((added as Node[]).includes(currentJumpPoint.target) || !(removed as Node[]).includes(currentJumpPoint.target)) {
                                continue
                            }

                            const ind = (removed as Node[]).indexOf(currentJumpPoint.target)
                            if (ind === -1) debugger

                            this.state.jumpPoints[this.state.jumpPoints.indexOf(currentJumpPoint)] = new JumpPoint(added[ind], currentJumpPoint.offset);

                        }
                    }
                }

                // reintroduce the cursors
                for (const jumpPoint of this.state.jumpPoints) {
                    if (jumpPoint.target instanceof HTMLElement) {
                        jumpPoint.target.classList.add("auto-completion-jump-cursor");
                    }
                }
            }
        )

        mutationObserver.observe(this.equation_field, {childList: true});
    }

    addCallbacks() {
        this.equation_field.addEventListener('keydown', (e: Event) => this.keyDownEvent((e as KeyboardEvent)));
        this.equation_field.addEventListener('input', (e) => this.inputEvent((e as InputEvent)));
        this.equation_field.addEventListener('focusout', (_ignored) => {
            console.log("focusout!")
        })

        if (this.resizable_element !== null) {
            this.observer.restore(this.resizable_element).then(() => this.resizable_element ? this.observer.observe(this.resizable_element) : {}, console.error);
        } else {
            console.error("no resizable element")
        }

        document.addEventListener('scroll', () => this.updatePositionCompletionList());
        document.addEventListener('resize', () => this.updatePositionCompletionList());
        this.completionsDiv.addEventListener("mousedown", (e) => {
            e.preventDefault();
        });
    }

    private getPartial() {
        const selection = this.equation_field.ownerDocument.getSelection();
        if (selection === null) {
            console.log("select: selection not found");
            return null;
        }
        const cursorPosition = getCursorPosition();
        const part = this.equation_field.innerText.slice(0, cursorPosition);

        // Matches: \{2n+1}[cmd], only at line end, thus at current caret position
        // Basically asserts whether we are currently in the midst of writing/selecting a valid command

        const preamble_pattern: string = String.raw`(?<preamble>(?<=[^\\]|^)(?:\\\\)*)`;
        const command_pattern: string = String.raw`(?<cmd>\\[A-Za-z@]+(?:\[])*(?:\[$)?(?:\{})*(?:\{$)?)`;

        const command_match = new RegExp(
            preamble_pattern + command_pattern + "$"
        ).exec(part);
        if (command_match === null) {
            // empty command
            if (new RegExp(preamble_pattern + String.raw`\\` + "$").exec(part) !== null) return "\\";
        }
        if (command_match === null) {
            console.log("select: nothing valid is currently selected");
            return null;
        }
        const start_of_token = command_match.index + command_match.groups!.preamble.length;
        console.log("this.equation_field.innerText.slice(start_of_token)", this.equation_field.innerText.slice(start_of_token))
        const token_length = new RegExp(command_pattern).exec(this.equation_field.innerText.slice(start_of_token))!.groups!.cmd.length;
        const currently_selected = this.equation_field.innerText.slice(start_of_token, start_of_token + token_length);

        console.log("select: change event", currently_selected);
        return currently_selected;
    }

    private selectElement(index: number, jump: boolean) {
        this.state.currentlySelected = index;
        this.completionsDiv.querySelector(".selected")?.classList.remove("selected");
        this.completionsDiv.children[index]?.classList.add("selected");

        if (jump)
            if (this.state.currentlyFittingCompletions.length > 0) {
                this.completionsDiv.querySelector(".selected")?.scrollIntoView({
                    block: "nearest", inline: "nearest", behavior: "instant"
                })
            }
    }

    updateCompletionList(updateLocation = true) {
        const previousSelection = this.state.currentlyFittingCompletions[this.state.currentlySelected]

        this.state.currentlyFittingCompletions = [];
        this.completionsDiv.innerHTML = '';

        const defer = () => {
            if (this.state.currentlyFittingCompletions.length === 0) {
                this.completionsDiv.style.display = "none"
            } else {
                this.completionsDiv.style.display = "block"
            }

            if (updateLocation) this.updatePositionCompletionList()
        }

        if (!this.state.active) {
            return defer();
        }

        this.state.partial = this.getPartial();
        console.log("partial='%s'", this.state.partial);
        if (this.state.partial === null) {
            return defer();
        }

        const matcherAndRanker = new MatcherAndRanker(this.state.allCompletions, this.state.lastAcceptedCompletions);
        this.state.currentlyFittingCompletions = matcherAndRanker.getCompletions(this.state.partial);

        if (previousSelection !== undefined) {
            this.state.currentlySelected = Math.max(this.state.currentlyFittingCompletions.map((completion) => completion.fun).indexOf(previousSelection.fun), 0);
        } else {
            this.state.currentlySelected = 0
        }

        console.log("currentlySelected=", this.state.currentlySelected)
        console.log(this.state.currentlyFittingCompletions)

        const start = performance.now();


        const fragment = document.createDocumentFragment();
        for (let i = 0; i < this.state.currentlyFittingCompletions.length; i++) {
            const element = this.state.currentlyFittingCompletions[i].renderInto(fragment, this.state.partial);

            element.addEventListener("click", () => this.selectElement(i, false))
            element.addEventListener("dblclick", () => this.acceptAutocompletion());
        }
        this.completionsDiv.appendChild(fragment);
        console.log("Time Taken:", performance.now() - start, "ms");

        this.selectElement(this.state.currentlySelected, true);

        return defer();
    }

    updatePositionCompletionList() {
        requestAnimationFrame(
            () => setTimeout(
                () => {
                    let target: Element | null;
                    const selection = window.getSelection();
                    // TODO: Return if selection or selection.focusNode is null before reading focusNode below.
                    if (selection?.focusNode === null) {
                        debugger;
                        return;
                    }

                    const fn = selection!.focusNode;
                    if (fn instanceof Text) {
                        // if there is a "temp" node for rendering, we skip it
                        if (!fn.nodeValue!.startsWith("\\")) {
                            target = fn.previousSibling as Element | null;
                        } else {
                            target = fn.parentNode as Element | null;
                        }
                    } else {
                        target = fn as Element | null;
                    }
                    if (target === null) {
                        if (this.state.active) debugger;
                        return;
                    }

                    console.log("update position", selection!.focusNode, target, target.getBoundingClientRect().top + target.getBoundingClientRect().height + "px", target.getBoundingClientRect().left + "px", target.getBoundingClientRect().height + "px");

                    this.completionsDiv.style.top = target.getBoundingClientRect().top + target.getBoundingClientRect().height + "px";
                    this.completionsDiv.style.left = target.getBoundingClientRect().left + "px";
                }, 0
            )
        )
    }

    jumpToNextJumpPoint() {
        if (this.state.jumpPoints.length === 0) {
            return false;
        }

        const jp = this.state.jumpPoints.shift()!;
        console.log("jumping to", jp)
        setCursorPosition(jp.target, jp.offset);

        if (jp.target instanceof HTMLElement) {
            jp.target.classList.remove("auto-completion-jump-cursor");
        }

        return true;
    }

    acceptAutocompletion() {
        const target = this.equation_field;
        const value = target.innerText;

        const currentPos = getCursorPosition();

        const left = value.substring(0, currentPos)
        const right = value.substring(currentPos)

        const selectedElement = this.state.currentlyFittingCompletions[this.state.currentlySelected];

        if (this.state.partial === null) {
            debugger;
            return;
        }

        const jumpPoints: number[] = []
        for (const part of selectedElement.fun.partwise()) {
            if (jumpPoints.length === 0) {
                jumpPoints.push(left.length - this.state.partial.length + part.length);
            } else {
                jumpPoints.push(jumpPoints[jumpPoints.length - 1] + part.length);
            }
        }

        if (!this.state.lastAcceptedCompletions.includes(selectedElement.fun)) {
            this.state.lastAcceptedCompletions.push(selectedElement.fun)
        }

        target.innerText = left.substring(0, left.length - this.state.partial.length) + selectedElement.fun.string() + right;
        target.dispatchEvent(new InputEvent("input", {bubbles: true}));

        const newJumpPoints = []
        for (const jumpPoint of jumpPoints) {
            const p = findElementBeforePosition(target, jumpPoint);
            if (p instanceof HTMLElement) {
                p.classList.add("auto-completion-jump-cursor");
            }

            newJumpPoints.push(new JumpPoint(p, jumpPoint));
        }

        this.state.jumpPoints = newJumpPoints.concat(this.state.jumpPoints)
        console.log("cjp", this.state.jumpPoints)
        this.completionsDiv.style.display = "none"

        console.assert(this.jumpToNextJumpPoint())

        this.state.active = false
    }


}

class DocumentObserver extends MutationObserver {
    overlayContainer: HTMLDivElement | null = null;
    attachedEquationField: AttachedEquationField | null = null;
    mutationNode: Node | null = null;

    constructor() {
        super((mutationList: MutationRecord[], o: MutationObserver) => (o as DocumentObserver).callback(mutationList, o));
    }

    callback(mutationList: MutationRecord[], _: MutationObserver) {
        for (const mutation of mutationList) {
            if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
                console.log('A child node has been added:', mutation.addedNodes);

                mutation.addedNodes.forEach(node => {
                    const elements = (node as Element).querySelectorAll('div[role="dialog"] > div > .notranslate');
                    if (elements.length > 0) {
                        console.log('Added node:', node, this);

                        const element = elements[0] as HTMLElement;
                        this.attachedEquationField = new AttachedEquationField(element);

                        this.overlayContainer!.appendChild(this.attachedEquationField.completionsDiv)
                        this.mutationNode = node;
                    }
                });
            }
            if (!debug) if (mutation.type === 'childList' && mutation.removedNodes.length > 0) {
                console.log('A child node has been removed:', mutation.removedNodes);
                mutation.removedNodes.forEach(node => {
                    if (this.mutationNode === node) {
                        this.attachedEquationField?.close();
                        this.attachedEquationField = null;
                    }
                });
            }
        }
    }

    findOverlayContainer() {
        console.log("observing searching for container!");
        this.overlayContainer = document.querySelector(".notion-overlay-container.notion-default-overlay-container");
        if (this.overlayContainer !== null && this.overlayContainer !== undefined) {
            console.log("observing", this.overlayContainer);
            this.observe(this.overlayContainer, {childList: true})
            return
        }
        setTimeout(() => this.findOverlayContainer(), 1000)
    }
}

export class Box {
    height: number;
    width: number;

    constructor(height: number, width: number) {
        this.height = height;
        this.width = width;
    }
}

class StoringResizeObserver extends ResizeObserver {
    storage_tag: string;
    kvStore: KVStore = new KVStore();

    constructor(storage_tag: string) {
        super((entries) => this.callback(entries));
        this.storage_tag = "size_" + storage_tag;
    }

    store(element: HTMLElement) {
        const box = new Box(element.clientHeight, element.clientWidth);

        // dont store this
        if (box.width === 0 || box.height === 0) return;

        this.kvStore.put(this.storage_tag, box).catch(console.error);
    }

    async restore(element: HTMLElement) {
        const box: Box | null = await this.kvStore.get(this.storage_tag);
        if (box !== null) {
            element.style.height = box.height + "px";
            element.style.width = box.width + "px";
            console.log("restored saved size values.", this.storage_tag, box);
        }

        return null;
    }

    callback(entries: ResizeObserverEntry[]): void {
        for (const entry of entries) {
            this.store(entry.target as HTMLElement);
        }
    }
}

const debug = false;


const completion_ranking = new Map<KatexFunction, number>()
for (const possibility of all_functions) {
    completion_ranking.set(possibility, 0)
}

const documentObserver = new DocumentObserver();
documentObserver.findOverlayContainer();

console.log("Extension Enabled.");
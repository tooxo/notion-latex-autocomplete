import * as browser from "webextension-polyfill"
import {Message, MessageBroker, QueryMessage, QueryResponse, StoreMessage, StoreResponse} from "./kv_store/message";

async function store<V>(storage_tag: string, val: V) {
    return await new Promise((
        resolve, reject
    ) => {
        browser.storage.local.set(
            {[storage_tag]: val}
        ).then(
            resolve,
            reject
        );
    })
}

async function restore<V>(storage_tag: string) {
    return await new Promise((resolve: (box: V) => void, reject) => {
        browser.storage.local.get(storage_tag).then((value) => {
            const box: V = value[storage_tag] as V;
            return resolve(box);
        }, reject)
    })
}

async function handleIncomingMessage(message: Message<unknown>): Promise<Message<unknown> | null> {
    switch (message.type) {
        case "notion-latex-message-store": {
            const m = message as StoreMessage<unknown>;
            await store(
                m.body.key,
                m.body.value
            );

            return new StoreResponse(m.id, null);
        }
        case "notion-latex-message-query": {
            const m = message as QueryMessage;

            const value = await restore(m.body);
            return new QueryResponse(m.id, value);
        }
        default: {
            return null;
        }
    }
}

new MessageBroker(handleIncomingMessage);
console.log("started isolated!")
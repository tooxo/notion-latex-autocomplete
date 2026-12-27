import {EntryBody, MessageBroker, QueryMessage, QueryResponse, StoreMessage} from "./message";

export class KVStore {
    messageBroker = new MessageBroker((_) => Promise.resolve(null));

    async get<V>(key: string): Promise<V | null> {
        const response = await this.messageBroker.query(
            new QueryMessage(
                crypto.randomUUID(), key,
            )
        );
        const m: QueryResponse<V> = response as QueryResponse<V>;
        return m.body;
    }

    async put<V>(key: string, value: V): Promise<void> {
        await this.messageBroker.query(
            new StoreMessage(crypto.randomUUID(), new EntryBody(key, value)),
        ).catch(console.error);
    }
}
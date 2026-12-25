// Cloudflare Workers 用の入口。画面のファイルは assets が返し、/relay/ だけここに来る。
import { createRelay } from './relay.mjs';

let relay;

export default {
  async fetch(request, env) {
    relay ??= createRelay(env);
    return (await relay(request)) ?? env.ASSETS.fetch(request);
  },
};

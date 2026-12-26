// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  dataFile: process.env.DATA_FILE || path.join(root, 'data', 'runtime.json'),
  confirmationTtlSeconds: Number(process.env.CONFIRMATION_TTL_SECONDS || 300),
  orderStepSeconds: Number(process.env.ORDER_STEP_SECONDS || 30),
  tokenTtlDays: Number(process.env.TOKEN_TTL_DAYS || 30),
  llm: {
    mode: process.env.LLM_MODE || 'auto', // auto | deterministic | required
    apiKey: process.env.LLM_API_KEY || '',
    baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: process.env.LLM_MODEL || '',
    inputCostPerMillion: Number(process.env.LLM_INPUT_COST_PER_MILLION || 0),
    outputCostPerMillion: Number(process.env.LLM_OUTPUT_COST_PER_MILLION || 0)
  }
};

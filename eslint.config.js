import { globalIgnores } from 'eslint/config'
import neostandard from 'neostandard'

export default [
  ...neostandard(),
  globalIgnores(['**/node_modules', '**/.lavoratore', '**/.wrangler']),
  // Globals of the Workers runtime
  { languageOptions: { globals: { WebSocketPair: 'readonly', WebSocketRequestResponsePair: 'readonly' } } }
]

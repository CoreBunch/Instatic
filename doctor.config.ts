import type { ReactDoctorConfig } from 'react-doctor/api'

export default {
  // Plugin examples are reference projects, outside the product health check.
  ignore: { files: ['examples/**'] },
  // Keep dependency names local to this scan. Use `bun audit` for advisories.
  supplyChain: { enabled: false },
  blocking: 'error',
  rules: {
    // ESLint enforces React Compiler diagnostics. Doctor no longer groups
    // them in a single category, so keep each visible as a warning here.
    'react-hooks-js/set-state-in-render': 'warn',
    'react-hooks-js/immutability': 'warn',
    'react-hooks-js/refs': 'warn',
    'react-hooks-js/purity': 'warn',
    'react-hooks-js/hooks': 'warn',
    'react-hooks-js/set-state-in-effect': 'warn',
    'react-hooks-js/globals': 'warn',
    'react-hooks-js/error-boundaries': 'warn',
    'react-hooks-js/preserve-manual-memoization': 'warn',
    'react-hooks-js/unsupported-syntax': 'warn',
    'react-hooks-js/component-hook-factories': 'warn',
    'react-hooks-js/static-components': 'warn',
    'react-hooks-js/use-memo': 'warn',
    'react-hooks-js/void-use-memo': 'warn',
    'react-hooks-js/incompatible-library': 'warn',
    'react-hooks-js/todo': 'warn',
    // Doctor cannot distinguish the exceptions in docs/reference/react-compiler.md.
    'react-doctor/react-compiler-no-manual-memoization': 'warn',
  },
} satisfies ReactDoctorConfig

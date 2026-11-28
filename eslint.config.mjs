import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**","out/**","build/**","next-env.d.ts","db/migrations/**","desktop/**","android/**","android-twa/**"]),
  {
    files: ["scripts/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  /*
   * `jsx-a11y` (8.4). The plugin already ships inside eslint-config-next, so
   * this costs no new dependency — it only switches the rules on.
   *
   * The split is deliberate. Anything that is an outright bug (a missing alt,
   * a role that contradicts its ARIA props, a positive tabindex) is an error and
   * fails the gate. The two "this div is interactive" rules are warnings,
   * because the 61 hits today are mostly genuine pointer affordances inside
   * surfaces that already handle keys on an ancestor — turning them into errors
   * would mean either 61 rushed edits or an ignore list, and neither makes the
   * app more keyboard-usable. `lint` pins the count with `--max-warnings`, so
   * new code cannot add to it while the backlog is worked down.
   */
  {
    files: ["**/*.tsx"],
    rules: {
      "jsx-a11y/alt-text": "error",
      "jsx-a11y/anchor-is-valid": "error",
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-role": "error",
      "jsx-a11y/role-has-required-aria-props": "error",
      "jsx-a11y/role-supports-aria-props": "error",
      "jsx-a11y/no-redundant-roles": "error",
      "jsx-a11y/tabindex-no-positive": "error",
      "jsx-a11y/no-static-element-interactions": "warn",
      "jsx-a11y/click-events-have-key-events": "warn",
      "jsx-a11y/no-autofocus": "off",
    },
  },
]);
export default eslintConfig;

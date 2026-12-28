# Screen design rules
The people using this are not comfortable with computers and have a customer in front of them.

1. **One obvious next step.** Each screen has a single primary button, saying exactly what it does ("Take $45.99", not "Submit").
2. **Words, not only icons.** Every icon has a visible label, except close, search and the trash can on each item of a sale.
3. **Big targets.** 44 px minimum; 56 px for anything used during a sale. Body text 16 px or more, never pale grey on white.
4. **Nothing is lost.** Changes save by themselves. If something can't be undone, say so before, in one sentence.
5. **Errors say what to do.** "The printer isn't answering. Check that it's on, then press Print again."
6. **No dead ends.** Empty screens explain what will appear and offer the button that fills them.
7. **Colour carries meaning.** The store accent is only for the primary action and the current selection. Category colours are a small dot on the category buttons, nowhere else. Green, red and amber mean good, problem, attention, and always come with words.
8. **Both languages, always.** `L('English', 'Français')`. Quebec French, "vous".
9. **Quiet motion.** Nothing moves for decoration; the computer is from 2013.

Use the parts in `src/renderer/ui/kit.tsx` and the classes in `ui/base.css` (page, panel, table, row, stack, cols-2, notice…).
Screen-specific styles go in a `style.css` in the module's folder, with class names starting with the module id. Use rem and the CSS variables; check dark mode and 1366×768.

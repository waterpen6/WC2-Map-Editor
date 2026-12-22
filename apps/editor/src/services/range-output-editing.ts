








const NUMBER_PATTERN = /-?\d+(?:\.\d+)?/gu;

function sliderFor(output: HTMLOutputElement): HTMLInputElement | null {
  const container = output.closest("label") ?? output.parentElement;
  const ranges = container?.querySelectorAll<HTMLInputElement>('input[type="range"]');
  if (ranges?.length === 1) return ranges[0]!;
  const sibling = output.previousElementSibling;
  return sibling instanceof HTMLInputElement && sibling.type === "range" ? sibling : null;
}

function displayFactor(output: HTMLOutputElement, slider: HTMLInputElement, shown: number): number {
  const value = slider.valueAsNumber;
  const max = Number(slider.max || "100");
  if (/%/u.test(output.textContent ?? "") && max <= 1) return 100;
  if (Number.isFinite(value) && value !== 0 && Number.isFinite(shown) && shown !== 0) {
    const ratio = shown / value;
    if (Math.abs(ratio - 100) < 0.5) return 100;
  }
  return 1;
}

function beginEditing(output: HTMLOutputElement, slider: HTMLInputElement): void {
  const numbers = (output.textContent ?? "").match(NUMBER_PATTERN) ?? [];
  if (numbers.length !== 1 || slider.disabled) return;
  const shown = Number(numbers[0]);
  const factor = displayFactor(output, slider, shown);
  const step = Number(slider.step) || 1;
  const input = document.createElement("input");
  input.type = "number";
  input.className = "style-range-number-input range-output-editor";
  input.value = String(Number.isFinite(shown) ? shown : slider.valueAsNumber * factor);
  input.step = String(step * factor);
  if (slider.min !== "") input.min = String(Number(slider.min) * factor);
  if (slider.max !== "") input.max = String(Number(slider.max) * factor);
  input.setAttribute("aria-label", slider.getAttribute("aria-label") ?? output.closest("label")?.textContent?.trim() ?? "数值");
  output.hidden = true;
  output.insertAdjacentElement("afterend", input);
  let finished = false;
  const finish = (commit: boolean): void => {
    if (finished) return;
    finished = true;
    const typed = Number(input.value.trim());
    input.remove();
    output.hidden = false;
    if (!commit || !input.value.trim() || !Number.isFinite(typed)) return;
    
    slider.value = String(typed / factor);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    else if (event.key === "Escape") { event.preventDefault(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (event) => event.stopPropagation());
  input.focus();
  input.select();
}

export function installRangeOutputEditing(root: Document = document): void {
  root.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const output = target.closest("output");
    if (!(output instanceof HTMLOutputElement) || output.getAttribute("role") === "button" || output.hidden) return;
    const slider = sliderFor(output);
    if (!slider) return;
    event.preventDefault();
    event.stopPropagation();
    beginEditing(output, slider);
  }, true);
}

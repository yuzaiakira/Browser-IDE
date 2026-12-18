// js-interpreter optionally uses Node's vm module to bound regular-expression
// execution. Browser workers have no Node vm capability; the interpreter's
// documented browser path keeps Interpreter.vm null and uses browser RegExp.
export default null;

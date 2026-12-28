"""Read a single in-memory Python source unit as data, never as executable code."""
try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (1, 1))
except ImportError:
    pass
import ast
import json
import sys
import re
import builtins
import symtable


def analyze(source):
    if "\r" in source.replace("\r\n", "") or "\f" in source or "# type:" in source:
        return {"reject":"parse-error"}
    tree = ast.parse(source)
    # Validate scope rules (return outside function, misplaced nonlocal, etc.).
    compile(tree, "<snapshot>", "exec", dont_inherit=True)
    if len(tree.body) > 4096:
        return {"reject":"limit"}
    starts = [0]
    for line in source.split("\n"):
        starts.append(starts[-1] + len(line.encode("utf-16-le")) // 2 + 1)
    units = []
    count = 0
    # Resolve missing global dependencies even when an unrelated scope happens
    # to contain a parameter or local with the same spelling.
    table = symtable.symtable(source, "<snapshot>", "exec")
    defined = set(dir(builtins)) | {"__name__", "__file__", "__doc__", "__package__"}
    defined.update(s.get_name() for s in table.get_symbols() if s.is_assigned() or s.is_imported())
    pending = [table]
    while pending:
        scope = pending.pop()
        for sym in scope.get_symbols():
            if sym.is_global() and sym.is_referenced() and sym.get_name() not in defined:
                return {"reject":"unresolved-call"}
        pending.extend(scope.get_children())
    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    forbidden = {"globals","locals","__import__","vars","getattr","setattr","delattr",
                 "hasattr","eval","exec","compile","__dict__","__builtins__","__globals__"}
    for stmt in tree.body:
        names, refs = set(), set()
        keep = True
        if isinstance(stmt, (*functions, ast.ClassDef)):
            names.add(stmt.name)
        if isinstance(stmt, functions):
            args = stmt.args
            params = [*args.args, *args.kwonlyargs, *args.posonlyargs, args.vararg, args.kwarg]
            # A decorator, default or annotation can execute during module import.
            keep = bool(stmt.decorator_list or args.defaults or any(args.kw_defaults) or
                        stmt.returns or getattr(stmt, "type_params", None) or
                        any(p and p.annotation for p in params))
        elif isinstance(stmt, ast.Assign) and all(isinstance(t, ast.Name) for t in stmt.targets):
            names.update(t.id for t in stmt.targets)
            keep = not isinstance(stmt.value, ast.Constant)
        for node in ast.walk(stmt):
            count += 1
            if count > 75000:
                return {"reject":"limit"}
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                return {"reject":"unresolved-import"}
            if isinstance(node, (ast.Name, ast.Attribute)):
                name = node.id if isinstance(node, ast.Name) else node.attr
                if name in forbidden:
                    return {"reject":"dynamic"}
                refs.add(name)
            if isinstance(node, (ast.Global, ast.Nonlocal)):
                refs.update(node.names)
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                # Forward references can appear inside quotes, including nested types.
                if len(node.value) > 4096:
                    return {"reject":"limit"}
                refs.update(re.findall(r"[^\W\d]\w*", node.value))
        # Keep a complete physical statement and all inline comments together.
        start = starts[stmt.lineno-1]
        end = min(starts[stmt.end_lineno], starts[-1]-1)
        if units and units[-1]["end"] > start:
            return {"reject":"unsafe-range"}
        units.append(dict(start=start,end=end,names=sorted(names),refs=sorted(refs),keep=keep))
    declared = {name for unit in units for name in unit["names"]}
    for unit in units:
        unit["refs"] = [name for name in unit["refs"] if name in declared]
    return dict(units=units, imports=[])


def closure(source, target):
    # Only whole, independent top-level statements. Reject decorators and
    # constructs whose execution order or bindings cannot be shown reliably.
    result = analyze(source)
    if "reject" in result:
        return None
    tree = ast.parse(source)
    defs = {}
    units = result["units"]
    if len(units) != len(tree.body):
        return None
    for i, (stmt, unit) in enumerate(zip(tree.body, units)):
        if getattr(stmt, "decorator_list", None):
            return None
        for name in unit["names"]:
            if name in defs:
                return None
            defs[name] = i
    if target not in defs:
        return None
    queue = [i for i,u in enumerate(units) if u["keep"]] + [defs[target]]
    seen = set()
    while queue:
        idx = queue.pop()
        if idx in seen:
            continue
        seen.add(idx)
        if len(seen) > 32:
            return None
        queue.extend(defs[n] for n in units[idx]["refs"])
    return [[tree.body[i].lineno, tree.body[i].end_lineno] for i in sorted(seen)]


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.buffer.read(256000).decode("utf-8"))
        print(json.dumps(closure(request["source"], request["target"])))
    except Exception:
        print("null")

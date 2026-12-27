/**
 * Runs as `python3 -I -c`, so it needs no file on disk: python can't read a script inside Electron's
 * asar archive. `-I` keeps modules of the analyzed repo off sys.path.
 * Reads one JSON list of paths on stdin and writes one JSON object of facts per line.
 */
export const PYTHON_HELPER = String.raw`
import ast, json, re, sys

HOLE = "\u0001"
HTTP = {"get", "post", "put", "patch", "delete", "head", "options"}

def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        return base + "." + node.attr if base else None
    if isinstance(node, ast.Call):
        base = dotted(node.func)
        return base + "()" if base else None
    return None

def text(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(v.value if isinstance(v, ast.Constant) else HOLE for v in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = text(node.left), text(node.right)
        if left is None and right is None:
            return None
        return (HOLE if left is None else left) + (HOLE if right is None else right)
    return None

def keyword(call, name):
    for k in call.keywords:
        if k.arg == name:
            return k.value
    return None

def annotation(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.BinOp):  # Repo | None
        sides = [s for s in (annotation(node.left), annotation(node.right)) if s]
        return sides[0] if len(sides) == 1 else None
    if isinstance(node, ast.Subscript) and (dotted(node.value) or "").split(".")[-1] in ("Optional", "Annotated"):
        inner = node.slice
        inner = getattr(inner, "value", inner) if type(inner).__name__ == "Index" else inner
        return annotation(inner.elts[0] if isinstance(inner, ast.Tuple) else inner)
    return dotted(node) if node is not None else None

def from_regex(route):
    """A regex route in the notation of path()."""
    route = re.sub(r"\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)", r"<\1>", route.lstrip("^").rstrip("$"))
    route = re.sub(r"\((?:[^()]|\([^()]*\))*\)", "<x>", route)
    return re.sub(r"\\(\W)", r"\1", route.replace("/?", "/"))

class Reader(ast.NodeVisitor):
    def __init__(self, source):
        self.lines = source.splitlines()
        self.scope = []
        self.classes = []
        self.type_only = False
        self.out = {"imports": [], "symbols": [], "calls": [], "vars": [], "routes": [], "http": [], "mounts": [], "main": False}

    def at(self, node):
        line = self.lines[node.lineno - 1] if node.lineno <= len(self.lines) else ""
        before = line.encode("utf-8")[: node.col_offset].decode("utf-8", "ignore")
        return {"line": node.lineno, "column": len(before.encode("utf-16-le")) // 2 + 1}

    def deferred(self):
        # A class body runs when its module loads. A function body does not.
        return self.type_only or (bool(self.scope) and self.scope != self.classes[-1:])

    def where(self):
        return ".".join(self.scope) or None

    def visit_Import(self, node):
        for a in node.names:
            self.out["imports"].append(dict(self.at(node), module=a.name, level=0, name=None, alias=a.asname, deferred=self.deferred()))

    def visit_ImportFrom(self, node):
        for a in node.names:
            self.out["imports"].append(dict(self.at(node), module=node.module or "", level=node.level, name=a.name, alias=a.asname, deferred=self.deferred()))

    def visit_If(self, node):
        test = ast.dump(node.test)
        if not self.scope and "'__name__'" in test and "'__main__'" in test:
            self.out["main"] = True
        was = self.type_only
        self.type_only = was or (dotted(node.test) or "").split(".")[-1] == "TYPE_CHECKING"
        for n in node.body:
            self.visit(n)
        self.type_only = was
        self.visit(node.test)
        for n in node.orelse:
            self.visit(n)

    def visit_ClassDef(self, node):
        self.define(node, "class", [b for b in map(dotted, node.bases) if b], None)

    def visit_FunctionDef(self, node):
        in_class = bool(self.classes) and self.scope == self.classes[-1:]
        args = node.args
        params = args.posonlyargs + args.args + args.kwonlyargs
        self.define(node, "method" if in_class else "function", [], params)

    visit_AsyncFunctionDef = visit_FunctionDef

    def define(self, node, kind, bases, params):
        for d in node.decorator_list:
            self.visit(d)
            self.decorator(d, node.name)
        # Functions inside functions belong to the outer one.
        record = not self.scope or kind == "method"
        qual = ".".join(self.scope + [node.name]) if record else self.where()
        if record:
            sig = "(" + ", ".join(p.arg for p in params) + ")" if params is not None else None
            self.out["symbols"].append(dict(self.at(node), qual=qual, kind=kind, bases=bases, signature=sig))
        saved = (self.scope, self.classes)
        if record:
            self.scope = qual.split(".")
        if kind == "class" and record:
            self.classes = self.classes + [node.name]
        elif kind == "class":
            self.classes = self.classes + [None]  # its methods are not the outer class's
        for p in params or []:
            a = annotation(p.annotation)
            if a:
                self.out["vars"].append({"scope": self.where(), "name": p.arg, "expr": a})
        for n in node.body:
            self.visit(n)
        self.scope, self.classes = saved

    def decorator(self, node, handler):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            return
        verb = node.func.attr
        if verb not in HTTP and verb not in ("route", "websocket", "api_route"):
            return
        arg = node.args[0] if node.args else keyword(node, "path") or keyword(node, "rule")
        route = text(arg) if arg is not None else None
        if route is None or (route and not route.startswith("/")):
            return
        methods = [verb.upper()]
        if verb in ("route", "api_route"):
            given = keyword(node, "methods")
            names = [text(e) for e in getattr(given, "elts", [])]
            methods = [m.upper() for m in names if m] or (["GET"] if verb == "route" else ["ANY"])
        for m in methods:
            self.out["routes"].append(dict(self.at(node), router=dotted(node.func.value), method=m, route=route, handler=".".join(self.scope + [handler])))

    def assign(self, target, value):
        name = dotted(target)
        if isinstance(value, ast.Await):
            value = value.value
        expr = dotted(value) if value is not None else None
        if not name or not expr:
            return
        scope = self.where()
        if name.startswith("self.") and self.classes:
            scope, name = self.classes[-1], name[5:]
            if scope is None:
                return
        entry = {"scope": scope, "name": name, "expr": expr}
        if isinstance(value, ast.Call):
            prefix = keyword(value, "prefix") or keyword(value, "url_prefix")
            entry["prefix"] = text(prefix) if prefix is not None else None
        self.out["vars"].append(entry)

    def visit_Assign(self, node):
        for t in node.targets:
            self.assign(t, node.value)
            if isinstance(t, ast.Name) and t.id == "urlpatterns":
                self.django(node.value)
        self.generic_visit(node)

    def visit_AugAssign(self, node):
        if isinstance(node.target, ast.Name) and node.target.id == "urlpatterns":
            self.django(node.value)
        self.generic_visit(node)

    def visit_AnnAssign(self, node):
        self.assign(node.target, node.value)
        name, a = dotted(node.target), annotation(node.annotation)
        if name and a and dotted(node.value) is None:
            self.out["vars"].append({"scope": self.where(), "name": name, "expr": a})
        self.generic_visit(node)

    def django(self, value):
        if isinstance(value, ast.BinOp):  # [...] + static(...)
            self.django(value.left)
            self.django(value.right)
        for call in getattr(value, "elts", []):
            if not isinstance(call, ast.Call) or len(call.args) < 2:
                continue
            func = (dotted(call.func) or "").split(".")[-1]
            if func not in ("path", "re_path", "url"):
                continue
            route, view = text(call.args[0]), call.args[1]
            if route is None:
                continue
            if func != "path":
                route = from_regex(route)
            if isinstance(view, ast.Call) and (dotted(view.func) or "").endswith("include"):
                included = view.args[0] if view.args else None
                child = text(included) or dotted(included) if included is not None else None
                if child:
                    self.out["mounts"].append(dict(self.at(call), parent="urlpatterns", child=child, prefix=route, urls=True))
            else:
                handler = dotted(view)
                self.out["routes"].append(dict(self.at(call), router="urlpatterns", method="ANY", route=route, handler=None, view=handler.replace(".as_view()", "") if handler else None))

    def visit_Call(self, node):
        expr = dotted(node.func)
        if expr:
            name = node.func
            self.out["calls"].append(dict(self.at(name), expr=expr, scope=self.where()))
        if isinstance(node.func, ast.Attribute):
            attr, receiver = node.func.attr, dotted(node.func.value) or ""
            if attr in ("include_router", "register_blueprint", "mount") and node.args:
                child = node.args[1] if attr == "mount" and len(node.args) > 1 else node.args[0]
                prefix = node.args[0] if attr == "mount" else keyword(node, "prefix") or keyword(node, "url_prefix")
                self.out["mounts"].append({"parent": receiver, "child": dotted(child), "prefix": (text(prefix) if prefix is not None else None) or "", "replaces": attr == "register_blueprint" and prefix is not None})
            low = receiver.lower()
            if (attr in HTTP or attr == "request") and any(w in low for w in ("request", "http", "client", "session", "api")):
                args = list(node.args)
                method = attr.upper()
                if attr == "request":
                    method = (text(args.pop(0)) if args else None) or "ANY"
                url = text(args[0]) if args else None
                if url:
                    self.out["http"].append(dict(self.at(node), method=method.upper(), url=url, scope=self.where()))
        self.generic_visit(node)

for path in json.load(sys.stdin):
    result = {"path": path}
    try:
        with open(path, "rb") as f:
            raw = f.read()
        reader = Reader(raw.decode("utf-8-sig", "replace"))
        reader.visit(ast.parse(raw))
        result["facts"] = reader.out
    except Exception as e:
        result["error"] = str(e)
    sys.stdout.write(json.dumps(result) + "\n")
    sys.stdout.flush()
`;

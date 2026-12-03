"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Database,
  User,
  Lock,
  Eye,
  EyeOff,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ArrowRight,
  ArrowLeft,
  Settings,
  AlertCircle,
  Loader2,
  Server,
} from "lucide-react";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Step = 1 | 2 | 3;
type DatabaseType = "sqlite" | "mysql";

interface DbValidation {
  tested: boolean;
  success: boolean;
  error?: string;
  version?: string;
  databaseExists: boolean;
}

interface InitStatus {
  inProgress: boolean;
  currentStep: string;
  error?: string;
  success: boolean;
}

const STEP_LABELS: Record<number, string> = {
  1: "数据库",
  2: "管理员",
  3: "确认",
}

function parseValidPort(rawPort: string): number | null {
  const trimmed = rawPort.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

export default function SetupPage() {
  const router = useRouter();
  const [checkingInit, setCheckingInit] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(1);

  // 数据库类型
  const [databaseType, setDatabaseType] = useState<DatabaseType>("sqlite");

  const checkInitStatus = useCallback(async () => {
    setCheckingInit(true);
    setStatusError(null);
    try {
      const response = await fetch("/api/setup/status", { cache: "no-store" });
      if (!response.ok) {
        setStatusError("无法检查系统初始化状态，请稍后重试");
        return;
      }
      const data = await response.json();
      if (typeof data?.initialized !== "boolean") {
        setStatusError("系统状态响应格式无效");
        return;
      }
      if (data.initialized) {
        router.replace("/nodes");
        return;
      }
    } catch (error) {
      console.error("Failed to check init status:", error);
      setStatusError("网络错误，无法检查系统初始化状态");
    } finally {
      setCheckingInit(false);
    }
  }, [router]);

  // 检查系统是否已初始化
  useEffect(() => {
    checkInitStatus();
  }, [checkInitStatus]);

  // Step 1: 数据库配置
  const [dbHost, setDbHost] = useState("localhost");
  const [dbPort, setDbPort] = useState("3306");
  const [dbUsername, setDbUsername] = useState("root");
  const [dbPassword, setDbPassword] = useState("");
  const [dbName, setDbName] = useState("clash_config");
  const [showDbPassword, setShowDbPassword] = useState(false);
  const [dbValidation, setDbValidation] = useState<DbValidation>({
    tested: false,
    success: false,
    databaseExists: false,
  });
  const [isTestingDb, setIsTestingDb] = useState(false);
  const dbTestReqIdRef = useRef(0);
  const dbTestAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      dbTestAbortRef.current?.abort();
    };
  }, []);

  // Step 2: 管理员配置
  const [adminUsername, setAdminUsername] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [step2Touched, setStep2Touched] = useState(false);

  // Step 3: 初始化状态
  const [initStatus, setInitStatus] = useState<InitStatus>({
    inProgress: false,
    currentStep: "",
    success: false,
  });

  // 重置验证状态并取消进行中的连接测试请求，避免旧响应覆盖新表单
  const resetDbValidation = () => {
    dbTestReqIdRef.current += 1;
    dbTestAbortRef.current?.abort();
    dbTestAbortRef.current = null;
    setIsTestingDb(false);
    setDbValidation({ tested: false, success: false, databaseExists: false });
  };

  // 测试数据库连接
  const testDatabaseConnection = async () => {
    // SQLite 不需要验证，直接通过
    if (databaseType === "sqlite") {
      setDbValidation({
        tested: true,
        success: true,
        version: "SQLite 3",
        databaseExists: true,
      });
      return;
    }

    // MySQL 参数校验
    if (!dbHost.trim() || !dbUsername.trim() || !dbName.trim()) {
      setDbValidation({
        tested: true,
        success: false,
        error: "请填写完整的数据库配置",
        databaseExists: false,
      });
      return;
    }

    const parsedPort = parseValidPort(dbPort);
    if (parsedPort === null) {
      setDbValidation({
        tested: true,
        success: false,
        error: "端口号必须为 1-65535 之间的合法整数",
        databaseExists: false,
      });
      return;
    }

    dbTestAbortRef.current?.abort();
    const controller = new AbortController();
    dbTestAbortRef.current = controller;
    const reqId = ++dbTestReqIdRef.current;

    setIsTestingDb(true);
    setDbValidation({
      tested: false,
      success: false,
      databaseExists: false,
    });

    try {
      const response = await fetch("/api/setup/validate-db", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          databaseType,
          host: dbHost.trim(),
          port: parsedPort,
          username: dbUsername.trim(),
          password: dbPassword,
          database: dbName.trim(),
        }),
      });

      let result: Record<string, unknown> | null = null;
      try {
        result = await response.json();
      } catch {
        result = null;
      }

      if (reqId !== dbTestReqIdRef.current) return;

      if (!response.ok) {
        setDbValidation({
          tested: true,
          success: false,
          error:
            typeof result?.error === "string" && result.error
              ? result.error
              : `连接校验失败 (${response.status})`,
          databaseExists: false,
        });
        return;
      }

      setDbValidation({
        tested: true,
        success: Boolean(result?.success),
        error: typeof result?.error === "string" ? result.error : undefined,
        version: typeof result?.version === "string" ? result.version : undefined,
        databaseExists: Boolean(result?.databaseExists),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (reqId !== dbTestReqIdRef.current) return;
      setDbValidation({
        tested: true,
        success: false,
        error: "网络请求失败",
        databaseExists: false,
      });
    } finally {
      if (reqId === dbTestReqIdRef.current) {
        setIsTestingDb(false);
      }
    }
  };

  // 验证 Step 2
  const validateStep2 = (): { valid: boolean; error?: string } => {
    if (adminUsername.trim().length < 3) {
      return { valid: false, error: "用户名至少 3 个字符（不含首尾空格）" };
    }
    if (adminPassword.length < 6) {
      return { valid: false, error: "密码至少 6 个字符" };
    }
    if (adminPassword !== confirmPassword) {
      return { valid: false, error: "两次输入的密码不一致" };
    }
    return { valid: true };
  };

  // 执行初始化
  const executeInitialize = async () => {
    if (initStatus.inProgress) return;
    const validation = validateStep2();
    if (!validation.valid) {
      setInitStatus({
        inProgress: false,
        currentStep: "",
        success: false,
        error: validation.error || "管理员配置无效",
      });
      return;
    }

    const parsedPort = parseValidPort(dbPort);
    if (databaseType === "mysql" && parsedPort === null) {
      setInitStatus({
        inProgress: false,
        currentStep: "",
        success: false,
        error: "数据库端口号无效",
      });
      return;
    }

    setInitStatus({
      inProgress: true,
      currentStep: databaseType === "sqlite" ? "正在初始化 SQLite..." : "正在创建数据库...",
      success: false,
    });

    try {
      const trimmedAdminUsername = adminUsername.trim();
      const body =
        databaseType === "sqlite"
          ? {
              databaseType,
              admin: {
                username: trimmedAdminUsername,
                password: adminPassword,
              },
            }
          : {
              databaseType,
              database: {
                host: dbHost.trim(),
                port: parsedPort,
                username: dbUsername.trim(),
                password: dbPassword,
                database: dbName.trim(),
              },
              admin: {
                username: trimmedAdminUsername,
                password: adminPassword,
              },
            };

      const response = await fetch("/api/setup/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      let result: Record<string, unknown> | null = null;
      try {
        result = await response.json();
      } catch {
        result = null;
      }

      if (response.ok && result?.success) {
        setInitStatus({
          inProgress: false,
          currentStep: "",
          success: true,
        });
      } else {
        setInitStatus({
          inProgress: false,
          currentStep: "",
          success: false,
          error:
            typeof result?.error === "string" && result.error
              ? result.error
              : `初始化失败 (${response.status})`,
        });
      }
    } catch {
      setInitStatus({
        inProgress: false,
        currentStep: "",
        success: false,
        error: "网络请求失败",
      });
    }
  };

  // 进入下一步
  const goToNextStep = () => {
    if (step === 1) {
      if (databaseType === "sqlite" || (dbValidation.success && parseValidPort(dbPort) !== null)) {
        setStep(2);
      }
    } else if (step === 2) {
      setStep2Touched(true);
      const validation = validateStep2();
      if (validation.valid) {
        setStep(3);
      }
    }
  };

  // 返回上一步（清空初始化报错）
  const goToPrevStep = () => {
    setInitStatus((prev) => ({ ...prev, error: undefined }));
    if (step === 2) setStep(1);
    else if (step === 3) setStep(2);
  };

  // 获取数据库名称
  const getDatabaseName = (): string => {
    return dbName.trim();
  };

  const mysqlPortInvalid = databaseType === "mysql" && parseValidPort(dbPort) === null;

  // 渲染步骤指示器
  const renderStepIndicator = () => (
    <ol className="mb-6 flex items-center gap-1.5" aria-label="初始化步骤">
      {[1, 2, 3].map((s, index) => {
        const done = s < step;
        const current = s === step;
        return (
          <li key={s} className="flex flex-1 items-center gap-1.5">
            <div
              className={`flex h-6 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors ${
                current
                  ? "bg-primary-soft"
                  : done
                    ? "text-foreground"
                    : "text-muted-foreground/70"
              }`}
            >
              {done ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-[hsl(var(--success))]" />
              ) : (
                <span className="font-mono text-[11px] tabular-nums">{s}</span>
              )}
              <span className="truncate">{STEP_LABELS[s]}</span>
            </div>
            {index < 2 && <span className="h-px flex-1 bg-border" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );

  // 渲染 Step 1: 数据库配置
  const renderStep1 = () => (
    <div className="space-y-4">
      {/* 数据库类型选择 */}
      <div className="space-y-1.5">
        <Label htmlFor="databaseType">数据库类型</Label>
        <Select
          value={databaseType}
          onValueChange={(value) => {
            setDatabaseType(value as DatabaseType);
            resetDbValidation();
          }}
        >
          <SelectTrigger id="databaseType">
            <SelectValue placeholder="选择数据库类型" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="sqlite">SQLite (轻量级，无需配置)</SelectItem>
            <SelectItem value="mysql">MySQL (需要 MySQL 服务器)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* SQLite 信息提示 */}
      {databaseType === "sqlite" && (
        <div className="flex items-start gap-2.5 rounded-md border bg-muted/40 px-3 py-2.5">
          <Database className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-foreground">使用 SQLite 数据库</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
              数据保存在 <code className="rounded bg-muted px-1 py-0.5 text-[11px]">data/clash.db</code>，无需额外配置。
            </p>
          </div>
        </div>
      )}

      {/* MySQL 配置字段 */}
      {databaseType === "mysql" && (
        <>
          {/* 主机和端口 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="dbHost">主机地址</Label>
              <div className="relative">
                <Server className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="dbHost"
                  placeholder="localhost"
                  value={dbHost}
                  onChange={(e) => {
                    setDbHost(e.target.value);
                    resetDbValidation();
                  }}
                  className="pl-8"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dbPort">端口</Label>
              <Input
                id="dbPort"
                inputMode="numeric"
                placeholder="3306"
                value={dbPort}
                onChange={(e) => {
                  setDbPort(e.target.value);
                  resetDbValidation();
                }}
                
              />
              {mysqlPortInvalid && (
                <p className="text-[11px] text-destructive">端口需为 1-65535 整数</p>
              )}
            </div>
          </div>

          {/* 用户名和密码 */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="dbUsername">用户名</Label>
              <div className="relative">
                <User className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="dbUsername"
                  placeholder="root"
                  value={dbUsername}
                  onChange={(e) => {
                    setDbUsername(e.target.value);
                    resetDbValidation();
                  }}
                  className="pl-8"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dbPassword">密码</Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="dbPassword"
                  type={showDbPassword ? "text" : "password"}
                  placeholder="数据库密码"
                  value={dbPassword}
                  onChange={(e) => {
                    setDbPassword(e.target.value);
                    resetDbValidation();
                  }}
                  className="pl-8 pr-8"
                />
                <button
                  type="button"
                  onClick={() => setShowDbPassword(!showDbPassword)}
                  aria-label={showDbPassword ? "隐藏数据库密码" : "显示数据库密码"}
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {showDbPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* 数据库名 */}
          <div className="space-y-2">
            <Label htmlFor="dbName">数据库名称</Label>
            <div className="relative">
              <Database className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="dbName"
                placeholder="clash_config"
                value={dbName}
                onChange={(e) => {
                  setDbName(e.target.value);
                  resetDbValidation();
                }}
                className="pl-8"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              如果数据库不存在，将在初始化时自动创建
            </p>
          </div>
        </>
      )}

      <Button
        type="button"
        variant="outline"
        onClick={testDatabaseConnection}
        disabled={
          isTestingDb ||
          (databaseType === "mysql" &&
            (!dbHost.trim() || !dbUsername.trim() || !dbName.trim() || mysqlPortInvalid))
        }
        className="w-full"
      >
        {isTestingDb ? (
          <>
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            测试连接中...
          </>
        ) : (
          <>
            <Database className="h-3.5 w-3.5" />
            {databaseType === "sqlite" ? "检查 SQLite 环境" : "测试连接"}
          </>
        )}
      </Button>

      {(dbValidation.tested || dbValidation.error) && (
        <div
          className={`rounded-md border px-3 py-2.5 ${
            dbValidation.success && !dbValidation.error
              ? "border-[hsl(var(--success))]/30 bg-success-soft"
              : "border-destructive/30 bg-destructive-soft"
          }`}
        >
          {dbValidation.success && !dbValidation.error ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[13px] font-medium">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{databaseType === "sqlite" ? "SQLite 可用" : "连接成功"}</span>
              </div>
              {databaseType === "mysql" && dbValidation.version && (
                <p className="font-mono text-[12px] text-muted-foreground">
                  MySQL {dbValidation.version}
                </p>
              )}
              {databaseType === "mysql" && !dbValidation.databaseExists && (
                <div className="mt-1.5 flex items-start gap-1.5 rounded border border-[hsl(var(--warning))]/30 px-2 py-1.5 text-[12px] leading-relaxed text-warning">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p>
                    数据库 <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{getDatabaseName()}</code> 不存在，将在初始化时自动创建
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-start gap-1.5 text-[12px] leading-relaxed">
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{dbValidation.error || "数据库连接校验失败"}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );

  // 渲染 Step 2: 管理员配置
  const renderStep2 = () => {
    const validation = validateStep2();
    const showStep2Error =
      !validation.valid &&
      validation.error &&
      (step2Touched ||
        adminUsername.length > 0 ||
        adminPassword.length > 0 ||
        confirmPassword.length > 0);

    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="adminUsername">管理员用户名</Label>
          <div className="relative">
            <User className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="adminUsername"
              placeholder="admin"
              value={adminUsername}
              onChange={(e) => setAdminUsername(e.target.value)}
              onBlur={() => setStep2Touched(true)}
              className="pl-8"
              autoComplete="username"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">至少 3 个字符（不含首尾空格）</p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="adminPassword">管理员密码</Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="adminPassword"
              type={showPassword ? "text" : "password"}
              placeholder="至少 6 位字符"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              onBlur={() => setStep2Touched(true)}
              className="pl-8 pr-8"
              autoComplete="new-password"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? "隐藏管理员密码" : "显示管理员密码"}
              className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {showPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="confirmPassword">确认密码</Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="confirmPassword"
              type={showConfirmPassword ? "text" : "password"}
              placeholder="再次输入密码"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              onBlur={() => setStep2Touched(true)}
              className="pl-8 pr-8"
              autoComplete="new-password"
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              aria-label={showConfirmPassword ? "隐藏确认密码" : "显示确认密码"}
              className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {showConfirmPassword ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {showStep2Error && (
          <div className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] leading-relaxed">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{validation.error}</span>
          </div>
        )}
      </div>
    );
  };

  // 渲染 Step 3: 确认初始化
  const renderStep3 = () => {
    if (initStatus.success) {
      return (
        <div className="space-y-5 py-2 text-center">
          <div className="flex justify-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-success-soft">
              <CheckCircle2 className="h-5 w-5" />
            </span>
          </div>
          <div className="space-y-1">
            <h3 className="text-[15px] font-semibold text-foreground">初始化完成</h3>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              系统配置已保存，现在可以开始使用了
            </p>
          </div>
          <Button
            type="button"
            onClick={() => { window.location.href = "/nodes"; }}
            className="w-full"
            size="lg"
          >
            进入系统
            <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <h3 className="text-label">配置摘要</h3>

          <dl className="divide-y rounded-md border bg-muted/30 px-3">
            <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
              <dt className="text-muted-foreground">数据库类型</dt>
              <dd className="font-medium">{databaseType === "sqlite" ? "SQLite" : "MySQL"}</dd>
            </div>
            {databaseType === "mysql" ? (
              <>
                <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
                  <dt className="text-muted-foreground">数据库服务器</dt>
                  <dd className="font-mono text-[12px] tabular-nums">{dbHost.trim()}:{dbPort.trim()}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
                  <dt className="text-muted-foreground">数据库用户</dt>
                  <dd className="font-mono text-[12px]">{dbUsername.trim()}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
                  <dt className="text-muted-foreground">数据库名称</dt>
                  <dd className="font-mono text-[12px]">{dbName.trim()}</dd>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
                <dt className="text-muted-foreground">数据文件</dt>
                <dd className="font-mono text-[12px]">data/clash.db</dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-4 py-2 text-[13px]">
              <dt className="text-muted-foreground">管理员用户名</dt>
              <dd className="font-medium">{adminUsername.trim()}</dd>
            </div>
          </dl>

          {databaseType === "mysql" && !dbValidation.databaseExists && (
            <div className="flex items-start gap-1.5 rounded-md border border-[hsl(var(--warning))]/30 bg-warning-soft px-3 py-2 text-[12px] leading-relaxed">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <p>
                将创建数据库 <code className="rounded bg-muted px-1 py-0.5 text-[11px]">{getDatabaseName()}</code>
              </p>
            </div>
          )}
        </div>

        {initStatus.error && (
          <div className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] leading-relaxed">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{initStatus.error}</span>
          </div>
        )}

        <Button
          type="button"
          onClick={executeInitialize}
          disabled={initStatus.inProgress}
          className="w-full"
          size="lg"
        >
          {initStatus.inProgress ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {initStatus.currentStep || "初始化中..."}
            </>
          ) : (
            <>
              <Settings className="h-3.5 w-3.5" />
              开始初始化
            </>
          )}
        </Button>

        <p className="text-center text-[11px] leading-relaxed text-muted-foreground">
          初始化将创建数据库表结构并保存配置文件
        </p>
      </div>
    );
  };

  // 步骤标题
  const stepTitles = {
    1: { title: "数据库配置", desc: databaseType === "sqlite" ? "选择 SQLite 数据库" : "配置 MySQL 数据库连接" },
    2: { title: "管理员配置", desc: "设置管理员账号和密码" },
    3: { title: "确认初始化", desc: "检查配置并完成初始化" },
  };

  // 检查初始化状态时显示 loading
  if (checkingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <RefreshCw className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (statusError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-[380px] rounded-lg border bg-card p-5 shadow-elevated">
          <h1 className="text-[15px] font-semibold text-foreground">状态检查失败</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{statusError}</p>
          <Button type="button" size="sm" className="mt-4" onClick={checkInitStatus}>
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-background">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.35] dark:opacity-[0.12]"
        style={{
          backgroundImage:
            "linear-gradient(to right, hsl(var(--border)) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border)) 1px, transparent 1px)",
          backgroundSize: "56px 56px",
          maskImage: "radial-gradient(ellipse 60% 55% at 50% 40%, black, transparent)",
          WebkitMaskImage: "radial-gradient(ellipse 60% 55% at 50% 40%, black, transparent)",
        }}
      />

      <div className="absolute right-4 top-4 z-20">
        <ThemeToggle />
      </div>

      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-[460px]">
          <div className="mb-7 flex flex-col items-center text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Settings className="h-6 w-6" />
            </span>
            <h1 className="mt-4 text-[19px] font-semibold tracking-[-0.02em] text-foreground">
              系统初始化
            </h1>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              首次运行，先配置数据库与管理员账号
            </p>
          </div>

          <div className="overflow-hidden rounded-lg border bg-card shadow-elevated">
            <div className="border-b px-4 py-3">{renderStepIndicator()}</div>

            <div className="space-y-4 px-5 py-4">
              <div>
                <h2 className="text-[14px] font-semibold text-foreground">{stepTitles[step].title}</h2>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
                  {stepTitles[step].desc}
                </p>
              </div>

              {step === 1 && renderStep1()}
              {step === 2 && renderStep2()}
              {step === 3 && renderStep3()}
            </div>

            {!initStatus.success && (
              <div className="flex items-center justify-between gap-2 border-t bg-muted/25 px-4 py-3">
                {step > 1 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={goToPrevStep}
                    disabled={initStatus.inProgress}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    上一步
                  </Button>
                ) : (
                  <span className="text-[11px] text-muted-foreground">共 3 步</span>
                )}

                {step < 3 && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={goToNextStep}
                    disabled={
                      (step === 1 && databaseType === "mysql" && (!dbValidation.success || mysqlPortInvalid)) ||
                      (step === 2 && !validateStep2().valid)
                    }
                  >
                    下一步
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            )}
          </div>

          <p className="mt-6 text-center text-[11px] text-muted-foreground">
            Clash Config Manager · {new Date().getFullYear()}
          </p>
        </div>
      </main>
    </div>
  );
}

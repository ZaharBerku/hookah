import { useCallback, useEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";
import {
  Button,
  Checkbox,
  Field,
  Flex,
  Modal,
  ProgressBar,
  Radio,
  Textarea,
  Typography,
} from "@strapi/design-system";
import { Lightning } from "@strapi/icons";
import { useFetchClient, useNotification } from "@strapi/strapi/admin";
import { warmMessage as message } from "./warm-translations";

const KINDS = ["listings", "products"];
const SECTIONS = ["hookah", "tobacco", "coal", "accessory", "pod", "bong", "blog", "other"];
const LOCALES = ["uk", "ru"];
const MAX_PATHS = 500;
const POLL_MS = 3000;
const KNOWN_ERRORS = new Set([
  "RUNNING",
  "NOT_CONFIGURED",
  "SITEMAP_FAILED",
  "NOTHING_FOUND",
  "NOTHING_SELECTED",
  "BAD_SELECTION",
  "BAD_PATHS",
  "TOO_MANY_PATHS",
]);

const progressValues = (run) => ({
  requested: run.requested,
  total: run.total,
  cached: run.cache?.HIT ?? 0,
  missing: run.missing ?? 0,
  failed: run.failed,
});

const preparing = (run) => run.state === "running" && run.total === 0;

const toggle = (list, value, on) => (on ? [...list, value] : list.filter((item) => item !== value));

const CheckboxGroup = ({ label, values, chosen, onChange, disabled }) => {
  const { formatMessage } = useIntl();
  return (
    <Flex direction="column" alignItems="flex-start" gap={2}>
      <Typography variant="sigma" textColor="neutral600">
        {formatMessage(message(label))}
      </Typography>
      <Flex wrap="wrap" gap={4}>
        {values.map(([value, id]) => (
          <Checkbox
            key={value}
            checked={chosen.includes(value)}
            disabled={disabled}
            onCheckedChange={(on) => onChange(toggle(chosen, value, on === true))}
          >
            {formatMessage(message(id))}
          </Checkbox>
        ))}
      </Flex>
    </Flex>
  );
};

const RunStatus = ({ run }) => {
  const { formatMessage } = useIntl();
  const percent = run.total ? Math.round((run.requested / run.total) * 100) : 0;
  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <Typography fontWeight="bold">{formatMessage(message(`state.${run.state}`))}</Typography>
      {run.state === "failed" ? (
        <Typography variant="omega" textColor="danger600">
          {formatMessage(message(`error.${KNOWN_ERRORS.has(run.error) ? run.error : "SITEMAP_FAILED"}`))}
        </Typography>
      ) : (
        <>
          <ProgressBar value={percent} style={{ width: "100%" }} />
          <Typography variant="omega">
            {formatMessage(message(preparing(run) ? "preparing" : "progress"), progressValues(run))}
          </Typography>
        </>
      )}
      {run.failedSample?.length ? (
        <Typography variant="pi" textColor="danger600">
          {formatMessage(message("failedSample"), {
            paths: run.failedSample.map(({ path, status }) => `${path} (${status || "—"})`).join(", "),
          })}
        </Typography>
      ) : null}
      {run.missingSample?.length ? (
        <Typography variant="pi" textColor="warning600">
          {formatMessage(message("missingSample"), { paths: run.missingSample.join(", ") })}
        </Typography>
      ) : null}
    </Flex>
  );
};

export const WarmCacheButton = () => {
  const { get, post, del } = useFetchClient();
  const { toggleNotification } = useNotification();
  const { formatMessage } = useIntl();
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState(null);
  const latest = useRef(0);
  const showRun = (next) => {
    latest.current += 1;
    setRun(next);
  };
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("sitemap");
  const [kinds, setKinds] = useState(KINDS);
  const [sections, setSections] = useState(SECTIONS);
  const [locales, setLocales] = useState(LOCALES);
  const [paths, setPaths] = useState("");
  const running = run?.state === "running";

  const refreshStatus = useCallback(async () => {
    const asked = latest.current;
    try {
      const { data } = await get("/storefront/warm");
      if (asked === latest.current) setRun(data?.data ?? null);
    } catch {
      // The next poll tries again.
    }
  }, [get]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(refreshStatus, POLL_MS);
    return () => clearInterval(timer);
  }, [running, refreshStatus]);

  const fail = (result) => {
    const code = KNOWN_ERRORS.has(result?.error) ? result.error : "REQUEST_FAILED";
    toggleNotification({
      type: code === "RUNNING" || code.startsWith("NOTHING") ? "warning" : "danger",
      message: formatMessage(message(`error.${code}`), {
        limit: result?.limit ?? MAX_PATHS,
        paths: (result?.invalid ?? []).join(", "),
      }),
    });
    if (result?.run) showRun(result.run);
  };

  const start = async () => {
    setBusy(true);
    try {
      const body =
        source === "paths" ? { paths: paths.split("\n") } : { kinds, sections, locales };
      const { data } = await post("/storefront/warm", body);
      const result = data?.data;
      if (!result?.ok) {
        fail(result);
        return;
      }
      showRun(result.run);
      toggleNotification({
        type: "success",
        message: formatMessage(message("started")),
      });
    } catch {
      fail(null);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      const { data } = await del(`/storefront/warm?id=${encodeURIComponent(run.id)}`);
      showRun(data?.data ?? null);
    } catch {
      fail(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal.Root open={open} onOpenChange={setOpen}>
      <Flex direction="column" alignItems="flex-start" gap={2}>
        <Modal.Trigger>
          <Button startIcon={<Lightning />} variant="secondary">
            {formatMessage(message("button"))}
          </Button>
        </Modal.Trigger>
        {running ? (
          <Typography variant="pi" textColor="neutral600">
            {formatMessage(message(preparing(run) ? "preparing" : "progress"), progressValues(run))}
          </Typography>
        ) : null}
      </Flex>
      <Modal.Content>
        <Modal.Header closeLabel={formatMessage(message("close"))}>
          <Modal.Title>{formatMessage(message("title"))}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Flex direction="column" alignItems="stretch" gap={5}>
            <Typography variant="omega" textColor="neutral600">
              {formatMessage(message("description"))}
            </Typography>
            {run ? <RunStatus run={run} /> : null}
            <Flex direction="column" alignItems="flex-start" gap={2}>
              <Typography variant="sigma" textColor="neutral600">
                {formatMessage(message("source"))}
              </Typography>
              <Radio.Group
                value={source}
                onValueChange={setSource}
                disabled={running}
                aria-label={formatMessage(message("source"))}
              >
                <Radio.Item value="sitemap">{formatMessage(message("source.sitemap"))}</Radio.Item>
                <Radio.Item value="paths">{formatMessage(message("source.paths"))}</Radio.Item>
              </Radio.Group>
            </Flex>
            {source === "sitemap" ? (
              <>
                <CheckboxGroup
                  label="kinds"
                  values={KINDS.map((kind) => [kind, `kind.${kind}`])}
                  chosen={kinds}
                  onChange={setKinds}
                  disabled={running}
                />
                <CheckboxGroup
                  label="sections"
                  values={SECTIONS.map((section) => [section, `section.${section}`])}
                  chosen={sections}
                  onChange={setSections}
                  disabled={running}
                />
                <CheckboxGroup
                  label="locales"
                  values={LOCALES.map((locale) => [locale, `locale.${locale}`])}
                  chosen={locales}
                  onChange={setLocales}
                  disabled={running}
                />
              </>
            ) : (
              <Field.Root
                name="warm-paths"
                hint={formatMessage(message("paths.hint"), { limit: MAX_PATHS })}
              >
                <Field.Label>{formatMessage(message("paths"))}</Field.Label>
                <Textarea
                  value={paths}
                  disabled={running}
                  onChange={(event) => setPaths(event.target.value)}
                />
                <Field.Hint />
              </Field.Root>
            )}
          </Flex>
        </Modal.Body>
        <Modal.Footer>
          <Modal.Close>
            <Button variant="tertiary">{formatMessage(message("close"))}</Button>
          </Modal.Close>
          {running ? (
            <Button variant="danger-light" onClick={stop} loading={busy} disabled={busy}>
              {formatMessage(message("stop"))}
            </Button>
          ) : (
            <Button onClick={start} loading={busy} disabled={busy}>
              {formatMessage(message("start"))}
            </Button>
          )}
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};

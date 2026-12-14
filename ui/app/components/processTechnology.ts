/**
 * The one technology a process group is filed under. Dynatrace lists everything it finds in a process,
 * libraries included: a Java application with a Redis or Kafka client carries `REDIS` and `APACHE_KAFKA`
 * next to `JAVA`. So a Java process is filed by its server or framework, and a data store counts only
 * when no application runtime is in the list.
 */
const JAVA_SERVERS: [string, string[]][] = [
  ["JBoss / WildFly", ["JBOSS", "JBOSS_EAP", "WILDFLY"]],
  ["WebLogic", ["WEBLOGIC"]],
  ["WebSphere", ["WEBSPHERE", "WEBSPHERE_LIBERTY"]],
  ["Tomcat", ["APACHE_TOMCAT"]],
  ["Jetty", ["JETTY"]],
];
const OTHERS: [string, string[]][] = [
  ["IIS", ["IIS", "IIS_APP_POOL"]],
  ["SQL Server", ["MICROSOFT_SQL_SERVER"]],
  [".NET", ["DOTNET", "CLR", "ASP_DOTNET", "ASP_DOTNET_CORE"]],
  ["Node.js", ["NODE_JS"]],
  ["PHP", ["PHP", "PHP_FPM"]],
  ["Python", ["PYTHON"]],
  ["Ruby", ["RUBY"]],
  ["Nginx", ["NGINX"]],
  ["Apache HTTP Server", ["APACHE_HTTP_SERVER"]],
  ["HAProxy", ["HAPROXY"]],
  ["Oracle", ["ORACLE_DATABASE", "ORACLE_DB_LISTENER"]],
  ["PostgreSQL", ["POSTGRE_SQL"]],
  ["MySQL / MariaDB", ["MYSQL", "MARIADB"]],
  ["MongoDB", ["MONGODB"]],
  ["Redis", ["REDIS"]],
  ["RabbitMQ", ["RABBIT_MQ"]],
  ["Go", ["GO"]],
];
const first = (rules: [string, string[]][], technologies: string[]) => rules.find(([, types]) => types.some((type) => technologies.includes(type)))?.[0];

export const processTechnology = (name: string, technologies: string[]): string => {
  if (technologies.includes("JAVA")) {
    if (/kafka|zookeeper|confluent/i.test(name)) return "Kafka";
    if (/^SpringBoot\b/i.test(name)) return "Spring Boot";
    return first(JAVA_SERVERS, technologies) ?? "Java";
  }
  return first(OTHERS, technologies) ?? "Other";
};

/** `com.acme.billing.Main`, possibly with more behind it; not a file name, which also has dots. */
const CLASS_NAME = /^(?:[a-z_][\w*-]*\.){2,}([A-Za-z_$][\w$*]*)(?=\s|$)/;
const FILE_NAME = /\.(jar|exe|dll|js|mjs|py|rb|php|sh|bin|war)$/i;

/**
 * What tells one process from the next, for a block with room for about ten characters. Detected names
 * of Java processes all start alike - `SpringBoot com.acme.billing.BillingApplication (prd)` - so a
 * Spring Boot application goes by the name it was given, or by its class, and any other Java program by
 * its class. The whole name stays in the hover title and the details.
 */
export const processLabel = (name: string): string => {
  const bare = name.replace(/^SpringBoot\s+/i, "");
  const isSpringBoot = bare !== name;
  // The profile, `(prd)`: on ECS the task's names follow it, and the closing bracket is gone when the
  // detected name was cut to its maximum length.
  const PROFILE = /\s*\(([^()]*)(?:\)|$)/;
  const profile = isSpringBoot ? PROFILE.exec(bare)?.[1] : undefined;
  const words = (profile === undefined ? bare : bare.replace(PROFILE, " ")).split(/\s+/).filter(Boolean);
  const inClass = (word: string) => (FILE_NAME.test(word) ? undefined : CLASS_NAME.exec(word)?.[1]);
  if (isSpringBoot && words.length > 0) {
    const type = inClass(words[0]);
    const label = type === undefined ? words[0] : type.replace(/(?<=.)(?:Spring)?(?:Boot)?Applicat(?:ion|io|i)?$/, "") || type;
    return profile ? `${label} ${profile}` : label;
  }
  const type = words.length > 0 ? inClass(words[0]) : undefined;
  return type ? [type, ...words.slice(1)].join(" ") : name;
};

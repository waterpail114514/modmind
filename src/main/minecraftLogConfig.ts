import { promises as fs } from 'node:fs'
import path from 'node:path'

// Mojang client-1.12.xml (SHA-1 bd65e7d2e3c237be76cfbef4c2405033d7f91521).
const clientConfig = `<?xml version="1.0" encoding="UTF-8"?>
<Configuration status="WARN">
    <Appenders>
        <Console name="SysOut" target="SYSTEM_OUT">
            <LegacyXMLLayout />
        </Console>
        <RollingRandomAccessFile name="File" fileName="logs/latest.log" filePattern="logs/%d{yyyy-MM-dd}-%i.log.gz">
            <PatternLayout pattern="[%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n" />
            <Policies>
                <TimeBasedTriggeringPolicy />
                <OnStartupTriggeringPolicy />
            </Policies>
        </RollingRandomAccessFile>
    </Appenders>
    <Loggers>
        <Root level="info">
            <filters>
                <MarkerFilter marker="NETWORK_PACKETS" onMatch="DENY" onMismatch="NEUTRAL" />
            </filters>
            <AppenderRef ref="SysOut"/>
            <AppenderRef ref="File"/>
        </Root>
    </Loggers>
</Configuration>`

export async function seedMinecraftLogConfig(resourceRoot: string): Promise<void> {
  const directory = path.join(resourceRoot, 'assets', 'log_configs')
  await fs.mkdir(directory, { recursive: true })
  try { await fs.writeFile(path.join(directory, 'client-1.12.xml'), clientConfig, { flag: 'wx' }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
}

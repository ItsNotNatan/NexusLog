#requires -Version 5.1
# StockLog - Central de Controle e Monitor de Logs (operacao real)
# Comunicacao com o Auto-Deploy por Named Pipe local. Nenhuma porta de rede adicional.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Core
[System.Windows.Forms.Application]::EnableVisualStyles()

$script:PipeName = 'StockLogAutoDeploy'
$script:LogSequence = 0
$script:LogCache = New-Object System.Collections.ArrayList
$script:ClosingAll = $false
$script:LatestStatus = $null
$script:MainForm = $null
$script:LogForm = $null

$script:ColorBg = [System.Drawing.Color]::FromArgb(14, 22, 34)
$script:ColorPanel = [System.Drawing.Color]::FromArgb(23, 34, 50)
$script:ColorPanel2 = [System.Drawing.Color]::FromArgb(30, 44, 63)
$script:ColorText = [System.Drawing.Color]::FromArgb(232, 239, 247)
$script:ColorMuted = [System.Drawing.Color]::FromArgb(153, 170, 190)
$script:ColorBlue = [System.Drawing.Color]::FromArgb(54, 132, 220)
$script:ColorGreen = [System.Drawing.Color]::FromArgb(44, 170, 116)
$script:ColorAmber = [System.Drawing.Color]::FromArgb(210, 151, 52)
$script:ColorRed = [System.Drawing.Color]::FromArgb(196, 77, 77)

function New-UiLabel {
    param([string]$Text, [int]$Size = 10, [bool]$Bold = $false, [System.Drawing.Color]$Color = $script:ColorText)
    $control = New-Object System.Windows.Forms.Label
    $control.Text = $Text
    $control.ForeColor = $Color
    $control.BackColor = [System.Drawing.Color]::Transparent
    $style = [System.Drawing.FontStyle]::Regular
    if ($Bold) { $style = [System.Drawing.FontStyle]::Bold }
    $control.Font = New-Object System.Drawing.Font('Segoe UI', $Size, $style)
    $control.AutoSize = $true
    return $control
}

function New-ActionButton {
    param([string]$Text, [System.Drawing.Color]$BackColor = $script:ColorPanel2, [int]$Width = 196)
    $button = New-Object System.Windows.Forms.Button
    $button.Text = $Text
    $button.Width = $Width
    $button.Height = 44
    $button.Margin = New-Object System.Windows.Forms.Padding(0, 0, 10, 7)
    $button.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
    $button.FlatAppearance.BorderSize = 1
    $button.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(55, 76, 102)
    $button.BackColor = $BackColor
    $button.ForeColor = $script:ColorText
    $button.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 9, [System.Drawing.FontStyle]::Regular)
    $button.Cursor = [System.Windows.Forms.Cursors]::Hand
    return $button
}

function Invoke-ManagerPipe {
    param([string]$Command, [long]$After = 0, [int]$TimeoutMs = 700)
    $client = $null
    $reader = $null
    $writer = $null
    try {
        $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $script:PipeName, [System.IO.Pipes.PipeDirection]::InOut)
        $client.Connect($TimeoutMs)
        $client.ReadTimeout = $TimeoutMs
        $client.WriteTimeout = $TimeoutMs
        $utf8 = New-Object System.Text.UTF8Encoding($false)
        $writer = New-Object System.IO.StreamWriter($client, $utf8)
        $writer.AutoFlush = $true
        $reader = New-Object System.IO.StreamReader($client, $utf8, $false, 4096, $true)
        $payload = [ordered]@{ command = $Command; after = $After } | ConvertTo-Json -Compress
        $writer.WriteLine($payload)
        $line = $reader.ReadLine()
        if ([string]::IsNullOrWhiteSpace($line)) { return $null }
        return ($line | ConvertFrom-Json)
    } catch {
        return $null
    } finally {
        if ($reader) { $reader.Dispose() }
        if ($writer) { $writer.Dispose() }
        if ($client) { $client.Dispose() }
    }
}

function Add-UiLog {
    param([string]$Text, [string]$Level = 'INFO')
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    $entry = [pscustomobject]@{ seq = -1; time = (Get-Date).ToString('o'); level = $Level; text = $Text }
    [void]$script:LogCache.Add($entry)
    while ($script:LogCache.Count -gt 3000) { $script:LogCache.RemoveAt(0) }
    Add-LogLineToView $entry
}

function Get-LogColor {
    param([string]$Level)
    switch ($Level) {
        'OK' { return [System.Drawing.Color]::FromArgb(103, 210, 151) }
        'WARN' { return [System.Drawing.Color]::FromArgb(242, 190, 91) }
        'ERROR' { return [System.Drawing.Color]::FromArgb(245, 111, 111) }
        'BACKUP' { return [System.Drawing.Color]::FromArgb(116, 177, 245) }
        'EVENT' { return [System.Drawing.Color]::FromArgb(190, 150, 245) }
        default { return [System.Drawing.Color]::FromArgb(210, 222, 235) }
    }
}

function Test-CurrentLogFilter {
    param($Entry)
    if (-not $script:LogFilter) { return $true }
    $selected = [string]$script:LogFilter.SelectedItem
    switch ($selected) {
        'Sucesso' { return $Entry.level -eq 'OK' }
        'Avisos' { return $Entry.level -eq 'WARN' }
        'Erros' { return $Entry.level -eq 'ERROR' }
        'Backups' { return $Entry.level -eq 'BACKUP' }
        default { return $true }
    }
}

function Add-LogLineToView {
    param($Entry)
    if (-not $script:LogBox -or $script:LogBox.IsDisposed) { return }
    if (-not (Test-CurrentLogFilter $Entry)) { return }
    $stamp = ''
    try { $stamp = ([datetime]$Entry.time).ToLocalTime().ToString('HH:mm:ss') } catch { $stamp = (Get-Date).ToString('HH:mm:ss') }
    $script:LogBox.SelectionStart = $script:LogBox.TextLength
    $script:LogBox.SelectionLength = 0
    $script:LogBox.SelectionColor = Get-LogColor ([string]$Entry.level)
    $script:LogBox.AppendText(('[{0}] [{1}] {2}' -f $stamp, $Entry.level, $Entry.text) + [Environment]::NewLine)
    $script:LogBox.SelectionStart = $script:LogBox.TextLength
    $script:LogBox.ScrollToCaret()
}

function Redraw-LogView {
    if (-not $script:LogBox -or $script:LogBox.IsDisposed) { return }
    $script:LogBox.Clear()
    foreach ($entry in $script:LogCache) { Add-LogLineToView $entry }
}

function Invoke-UiAction {
    param([string]$Command, [string]$Description)
    Add-UiLog ("Solicitando: {0}." -f $Description) 'EVENT'
    $response = Invoke-ManagerPipe -Command $Command -TimeoutMs 10000
    if ($null -eq $response) {
        Add-UiLog 'Nao foi possivel conectar ao Auto-Deploy. Verifique a janela minimizada do gerenciador.' 'WARN'
        [System.Windows.Forms.MessageBox]::Show('O Auto-Deploy ainda nao respondeu. Verifique se a janela minimizada do Auto-Deploy esta aberta e se nao existe uma solicitacao de credenciais pendente.', 'StockLog - Gerenciador indisponivel', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
        return
    }
    if ($response.message) { Add-UiLog ([string]$response.message) ($(if ($response.ok) { 'OK' } else { 'WARN' })) }
    if (-not $response.ok) {
        [System.Windows.Forms.MessageBox]::Show([string]$response.message, 'StockLog - Aviso', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
    }
    Refresh-ManagerStatus
}

function Set-StatusValue {
    param($Label, [bool]$Online, [string]$OnlineText = 'ONLINE')
    if ($Online) { $Label.Text = $OnlineText; $Label.ForeColor = $script:ColorGreen }
    else { $Label.Text = 'OFFLINE'; $Label.ForeColor = $script:ColorRed }
}

function Refresh-ManagerStatus {
    $response = Invoke-ManagerPipe -Command 'status' -TimeoutMs 4500
    if ($null -eq $response -or -not $response.ok -or -not $response.status) {
        $script:ManagerConnected = $false
        $script:OverallValue.Text = 'AGUARDANDO AUTO-DEPLOY'
        $script:OverallValue.ForeColor = $script:ColorAmber
        Set-StatusValue $script:PBValue $false
        Set-StatusValue $script:APIValue $false
        Set-StatusValue $script:FrontValue $false
        $script:UsersValue.Text = '--'
        $script:UsersHint.Text = 'metricas aguardando conexao'
        $script:LatencyValue.Text = '-- ms'
        $script:LatencyHint.Text = 'aguardando resposta da API'
        $script:DbValue.Text = '-- ms'
        $script:DbHint.Text = 'aguardando consulta autenticada'
        $script:ConnectionHint.Text = 'Canal local: desconectado'
        return
    }

    $script:ManagerConnected = $true
    $status = $response.status
    $script:LatestStatus = $status
    if ($status.logFile) { $script:LogPathLabel.Text = ('Historico: ' + [string]$status.logFile) }
    Set-StatusValue $script:PBValue ([bool]$status.services.pocketbase)
    Set-StatusValue $script:APIValue ([bool]$status.services.api)
    Set-StatusValue $script:FrontValue ([bool]$status.services.front)

    switch ([string]$status.state) {
        'ONLINE' { $script:OverallValue.Text = 'STOCKLOG OPERACIONAL'; $script:OverallValue.ForeColor = $script:ColorGreen }
        'PARTIAL' { $script:OverallValue.Text = 'SERVICOS PARCIALMENTE ONLINE'; $script:OverallValue.ForeColor = $script:ColorAmber }
        'STARTING' { $script:OverallValue.Text = 'INICIALIZANDO SERVICOS'; $script:OverallValue.ForeColor = $script:ColorAmber }
        'PAUSED' { $script:OverallValue.Text = 'SISTEMA PAUSADO'; $script:OverallValue.ForeColor = $script:ColorAmber }
        default { $script:OverallValue.Text = 'SISTEMA PARADO'; $script:OverallValue.ForeColor = $script:ColorMuted }
    }

    if ($null -ne $status.metrics.usersOnline) {
        $script:UsersValue.Text = [string]$status.metrics.usersOnline
        $script:UsersValue.ForeColor = $script:ColorGreen
        $script:UsersHint.Text = 'usuarios autenticados unicos'
    } else {
        $script:UsersValue.Text = '--'
        $script:UsersValue.ForeColor = $script:ColorMuted
        $script:UsersHint.Text = 'aplique a etapa de metricas no servidor'
    }

    if ($null -ne $status.metrics.apiRttMs) {
        $rtt = [double]$status.metrics.apiRttMs
        $script:LatencyValue.Text = ('{0:N1} ms' -f $rtt)
        if ($rtt -lt 100) { $script:LatencyValue.ForeColor = $script:ColorGreen }
        elseif ($rtt -lt 250) { $script:LatencyValue.ForeColor = $script:ColorAmber }
        else { $script:LatencyValue.ForeColor = $script:ColorRed }
        if ($null -ne $status.metrics.apiProcessingMs) {
            $script:LatencyHint.Text = ('RTT local; API interna {0:N1} ms' -f [double]$status.metrics.apiProcessingMs)
        } else { $script:LatencyHint.Text = 'RTT HTTP medido localmente' }
    } else {
        $script:LatencyValue.Text = '-- ms'
        $script:LatencyValue.ForeColor = $script:ColorMuted
        $script:LatencyHint.Text = 'API ainda indisponivel'
    }

    if ($null -ne $status.metrics.pocketbaseQueryMs) {
        $dbms = [double]$status.metrics.pocketbaseQueryMs
        $script:DbValue.Text = ('{0:N1} ms' -f $dbms)
        if ($dbms -lt 100) { $script:DbValue.ForeColor = $script:ColorGreen }
        elseif ($dbms -lt 250) { $script:DbValue.ForeColor = $script:ColorAmber }
        else { $script:DbValue.ForeColor = $script:ColorRed }
        $script:DbHint.Text = 'consulta real ao PocketBase'
    } else {
        $script:DbValue.Text = '-- ms'
        $script:DbValue.ForeColor = $script:ColorMuted
        $script:DbHint.Text = 'metricas do banco indisponiveis'
    }

    if ($status.lastBackup) {
        try { $script:BackupHint.Text = ('Ultimo backup: ' + ([datetime]$status.lastBackup.data).ToLocalTime().ToString('dd/MM HH:mm')) }
        catch { $script:BackupHint.Text = ('Ultimo backup: ' + [string]$status.lastBackup.nome) }
    } else { $script:BackupHint.Text = 'Nenhum backup localizado na pasta Backups' }

    if ($status.metrics.error) { $script:ConnectionHint.Text = ('PocketBase: ' + [string]$status.metrics.error) }
    elseif (-not $status.metrics.metricsAvailable -and $status.services.api) { $script:ConnectionHint.Text = 'API online; endpoint de metricas ainda nao encontrado.' }
    else { $script:ConnectionHint.Text = 'Canal local: conectado • sem porta de rede adicional' }

    if ($status.paused) { $script:PauseButton.Text = '▶   RETOMAR SISTEMA' }
    else { $script:PauseButton.Text = 'Ⅱ   PAUSAR SISTEMA' }
}

function Refresh-ManagerLogs {
    $response = Invoke-ManagerPipe -Command 'logs' -After $script:LogSequence -TimeoutMs 500
    if ($null -eq $response -or -not $response.ok) { return }
    if ($response.truncated) {
        Add-UiLog 'O historico em memoria foi renovado; exibindo as linhas mais recentes.' 'WARN'
    }
    foreach ($entry in $response.lines) {
        $script:LogSequence = [Math]::Max($script:LogSequence, [long]$entry.seq)
        [void]$script:LogCache.Add($entry)
        while ($script:LogCache.Count -gt 3000) { $script:LogCache.RemoveAt(0) }
        Add-LogLineToView $entry
    }
}

# ---------------- Janela do Monitor de Logs ----------------
$script:LogForm = New-Object System.Windows.Forms.Form
$script:LogForm.Text = 'StockLog - Monitor de Logs'
$script:LogForm.StartPosition = 'Manual'
$script:LogForm.Size = New-Object System.Drawing.Size(850, 690)
$script:LogForm.MinimumSize = New-Object System.Drawing.Size(650, 420)
$script:LogForm.BackColor = $script:ColorBg
$script:LogForm.ForeColor = $script:ColorText
$script:LogForm.Font = New-Object System.Drawing.Font('Segoe UI', 9)

$logHeader = New-Object System.Windows.Forms.Panel
$logHeader.Location = New-Object System.Drawing.Point(0, 0)
$logHeader.Size = New-Object System.Drawing.Size(850, 76)
$logHeader.Anchor = 'Top,Left,Right'
$logHeader.BackColor = $script:ColorPanel
$script:LogForm.Controls.Add($logHeader)
$logTitle = New-UiLabel 'STOCKLOG  /  MONITOR DE LOGS' 14 $true
$logTitle.Location = New-Object System.Drawing.Point(18, 11)
$logHeader.Controls.Add($logTitle)
$logSubtitle = New-UiLabel 'Logs reais do Auto-Deploy • atualizacao em tempo real' 9 $false $script:ColorMuted
$logSubtitle.Location = New-Object System.Drawing.Point(20, 42)
$logHeader.Controls.Add($logSubtitle)

$script:LogFilter = New-Object System.Windows.Forms.ComboBox
$script:LogFilter.DropDownStyle = 'DropDownList'
$script:LogFilter.Items.AddRange([object[]]@('Todos', 'Sucesso', 'Avisos', 'Erros', 'Backups'))
$script:LogFilter.SelectedIndex = 0
$script:LogFilter.Size = New-Object System.Drawing.Size(130, 28)
$script:LogFilter.Location = New-Object System.Drawing.Point(690, 22)
$script:LogFilter.Anchor = 'Top,Right'
$script:LogFilter.BackColor = $script:ColorPanel2
$script:LogFilter.ForeColor = $script:ColorText
$logHeader.Controls.Add($script:LogFilter)

$script:LogBox = New-Object System.Windows.Forms.RichTextBox
$script:LogBox.Location = New-Object System.Drawing.Point(0, 76)
$script:LogBox.Size = New-Object System.Drawing.Size(850, 568)
$script:LogBox.Anchor = 'Top,Bottom,Left,Right'
$script:LogBox.ReadOnly = $true
$script:LogBox.BorderStyle = 'None'
$script:LogBox.BackColor = [System.Drawing.Color]::FromArgb(9, 15, 24)
$script:LogBox.ForeColor = [System.Drawing.Color]::FromArgb(210, 222, 235)
$script:LogBox.Font = New-Object System.Drawing.Font('Consolas', 9.5)
$script:LogBox.DetectUrls = $false
$script:LogBox.WordWrap = $false
$script:LogForm.Controls.Add($script:LogBox)

$logFooter = New-Object System.Windows.Forms.Panel
$logFooter.Location = New-Object System.Drawing.Point(0, 644)
$logFooter.Size = New-Object System.Drawing.Size(850, 46)
$logFooter.Anchor = 'Bottom,Left,Right'
$logFooter.BackColor = $script:ColorPanel
$script:LogForm.Controls.Add($logFooter)
$script:LogPathLabel = New-UiLabel 'Historico: aguardando conexao ao Auto-Deploy' 8 $false $script:ColorMuted
$script:LogPathLabel.Location = New-Object System.Drawing.Point(12, 15)
$script:LogPathLabel.AutoEllipsis = $true
$script:LogPathLabel.Width = 620
$logFooter.Controls.Add($script:LogPathLabel)
$clearViewButton = New-Object System.Windows.Forms.Button
$clearViewButton.Text = 'Limpar visualizacao'
$clearViewButton.Size = New-Object System.Drawing.Size(142, 28)
$clearViewButton.Location = New-Object System.Drawing.Point(690, 8)
$clearViewButton.Anchor = 'Top,Right'
$clearViewButton.FlatStyle = 'Flat'
$clearViewButton.BackColor = $script:ColorPanel2
$clearViewButton.ForeColor = $script:ColorText
$clearViewButton.FlatAppearance.BorderColor = [System.Drawing.Color]::FromArgb(55, 76, 102)
$logFooter.Controls.Add($clearViewButton)
$clearViewButton.Add_Click({
    $script:LogBox.Clear()
    [void]$script:LogCache.Clear()
    Add-UiLog 'Visualizacao limpa. O arquivo historico no disco foi preservado.' 'INFO'
})
$script:LogFilter.Add_SelectedIndexChanged({ Redraw-LogView })

# ---------------- Janela da Central de Controle ----------------
$script:MainForm = New-Object System.Windows.Forms.Form
$script:MainForm.Text = 'StockLog - Central de Controle'
$script:MainForm.StartPosition = 'Manual'
$script:MainForm.Size = New-Object System.Drawing.Size(690, 760)
$script:MainForm.MinimumSize = New-Object System.Drawing.Size(650, 670)
$script:MainForm.BackColor = $script:ColorBg
$script:MainForm.ForeColor = $script:ColorText
$script:MainForm.Font = New-Object System.Drawing.Font('Segoe UI', 9)

$header = New-Object System.Windows.Forms.Panel
$header.Location = New-Object System.Drawing.Point(0, 0)
$header.Size = New-Object System.Drawing.Size(690, 112)
$header.Anchor = 'Top,Left,Right'
$header.BackColor = $script:ColorPanel
$script:MainForm.Controls.Add($header)
$brand = New-UiLabel 'STOCKLOG' 23 $true
$brand.Location = New-Object System.Drawing.Point(22, 13)
$header.Controls.Add($brand)
$tagline = New-UiLabel 'CENTRAL DE CONTROLE  /  SERVIDOR LOCAL' 8 $true $script:ColorMuted
$tagline.Location = New-Object System.Drawing.Point(25, 54)
$header.Controls.Add($tagline)
$script:OverallValue = New-UiLabel 'CONECTANDO AO AUTO-DEPLOY...' 10 $true $script:ColorAmber
$script:OverallValue.Location = New-Object System.Drawing.Point(25, 81)
$header.Controls.Add($script:OverallValue)

$body = New-Object System.Windows.Forms.Panel
$body.Location = New-Object System.Drawing.Point(0, 112)
$body.Size = New-Object System.Drawing.Size(690, 594)
$body.Anchor = 'Top,Bottom,Left,Right'
$body.AutoScroll = $true
$body.Padding = New-Object System.Windows.Forms.Padding(16, 12, 16, 12)
$body.BackColor = $script:ColorBg
$script:MainForm.Controls.Add($body)

$servicesTitle = New-UiLabel 'STATUS DOS SERVICOS' 9 $true $script:ColorMuted
$servicesTitle.Location = New-Object System.Drawing.Point(18, 8)
$body.Controls.Add($servicesTitle)

function New-ServiceCard {
    param([string]$Name, [string]$Port, [int]$X)
    $panel = New-Object System.Windows.Forms.Panel
    $panel.Location = New-Object System.Drawing.Point($X, 34)
    $panel.Size = New-Object System.Drawing.Size(198, 82)
    $panel.BackColor = $script:ColorPanel
    $nameLabel = New-UiLabel $Name 9 $true
    $nameLabel.Location = New-Object System.Drawing.Point(12, 10)
    $panel.Controls.Add($nameLabel)
    $valueLabel = New-UiLabel 'AGUARDANDO' 10 $true $script:ColorMuted
    $valueLabel.Location = New-Object System.Drawing.Point(12, 34)
    $panel.Controls.Add($valueLabel)
    $portLabel = New-UiLabel ("PORTA {0}" -f $Port) 8 $false $script:ColorMuted
    $portLabel.Location = New-Object System.Drawing.Point(12, 59)
    $panel.Controls.Add($portLabel)
    $body.Controls.Add($panel)
    return $valueLabel
}
$script:PBValue = New-ServiceCard 'POCKETBASE' '8092' 18
$script:APIValue = New-ServiceCard 'API / WEBSOCKET' '3002' 230
$script:FrontValue = New-ServiceCard 'FRONTEND' '8083' 442

$metricsTitle = New-UiLabel 'METRICAS DO SISTEMA' 9 $true $script:ColorMuted
$metricsTitle.Location = New-Object System.Drawing.Point(18, 130)
$body.Controls.Add($metricsTitle)

function New-MetricCard {
    param([string]$Title, [int]$X)
    $panel = New-Object System.Windows.Forms.Panel
    $panel.Location = New-Object System.Drawing.Point($X, 154)
    $panel.Size = New-Object System.Drawing.Size(198, 92)
    $panel.BackColor = $script:ColorPanel
    $titleLabel = New-UiLabel $Title 8 $true $script:ColorMuted
    $titleLabel.Location = New-Object System.Drawing.Point(11, 8)
    $panel.Controls.Add($titleLabel)
    $valueLabel = New-UiLabel '--' 18 $true $script:ColorMuted
    $valueLabel.Location = New-Object System.Drawing.Point(11, 28)
    $panel.Controls.Add($valueLabel)
    $hintLabel = New-UiLabel 'aguardando metricas' 7 $false $script:ColorMuted
    $hintLabel.Location = New-Object System.Drawing.Point(11, 67)
    $panel.Controls.Add($hintLabel)
    $body.Controls.Add($panel)
    return [pscustomobject]@{ Value = $valueLabel; Hint = $hintLabel }
}
$usersMetric = New-MetricCard 'USUARIOS ONLINE' 18
$script:UsersValue = $usersMetric.Value
$script:UsersHint = $usersMetric.Hint
$latencyMetric = New-MetricCard 'LATENCIA API (RTT LOCAL)' 230
$script:LatencyValue = $latencyMetric.Value
$script:LatencyHint = $latencyMetric.Hint
$dbMetric = New-MetricCard 'CONSULTA POCKETBASE' 442
$script:DbValue = $dbMetric.Value
$script:DbHint = $dbMetric.Hint

$actionsTitle = New-UiLabel 'ACOES DO SISTEMA' 9 $true $script:ColorMuted
$actionsTitle.Location = New-Object System.Drawing.Point(18, 261)
$body.Controls.Add($actionsTitle)
$actionsPanel = New-Object System.Windows.Forms.FlowLayoutPanel
$actionsPanel.Location = New-Object System.Drawing.Point(16, 286)
$actionsPanel.Size = New-Object System.Drawing.Size(650, 230)
$actionsPanel.WrapContents = $true
$actionsPanel.FlowDirection = 'LeftToRight'
$actionsPanel.BackColor = [System.Drawing.Color]::Transparent
$body.Controls.Add($actionsPanel)

$startButton = New-ActionButton '▶   INICIAR SISTEMA' $script:ColorGreen
$restartButton = New-ActionButton '↻   REINICIAR SISTEMA' $script:ColorBlue
$script:PauseButton = New-ActionButton 'Ⅱ   PAUSAR SISTEMA'
$stopButton = New-ActionButton '■   PARAR SISTEMA' $script:ColorRed
$updateButton = New-ActionButton '⇧   VERIFICAR ATUALIZACOES'
$backupButton = New-ActionButton '▣   FAZER BACKUP AGORA'
$diagnosticButton = New-ActionButton '⌕   DIAGNOSTICO'
$openSystemButton = New-ActionButton '◉   ABRIR STOCKLOG'
$openPBButton = New-ActionButton '▤   PAINEL POCKETBASE'
$openLogsButton = New-ActionButton '▤   MONITOR DE LOGS'
$shutdownButton = New-ActionButton '⏻   ENCERRAR TUDO' $script:ColorRed 195
$shutdownButton.Location = New-Object System.Drawing.Point(435, 25)
$header.Controls.Add($shutdownButton)
foreach ($button in @($startButton,$restartButton,$script:PauseButton,$stopButton,$updateButton,$backupButton,$diagnosticButton,$openSystemButton,$openPBButton,$openLogsButton)) {
    $actionsPanel.Controls.Add($button)
}

$script:BackupHint = New-UiLabel 'Ultimo backup: verificando...' 8 $false $script:ColorMuted
$script:BackupHint.Location = New-Object System.Drawing.Point(20, 527)
$body.Controls.Add($script:BackupHint)
$script:ConnectionHint = New-UiLabel 'Canal local: conectando...' 8 $false $script:ColorMuted
$script:ConnectionHint.Location = New-Object System.Drawing.Point(20, 551)
$script:ConnectionHint.AutoEllipsis = $true
$script:ConnectionHint.Width = 630
$body.Controls.Add($script:ConnectionHint)

$footer = New-Object System.Windows.Forms.Panel
$footer.Location = New-Object System.Drawing.Point(0, 706)
$footer.Size = New-Object System.Drawing.Size(690, 54)
$footer.Anchor = 'Bottom,Left,Right'
$footer.BackColor = $script:ColorPanel
$script:MainForm.Controls.Add($footer)
$footerNote = New-UiLabel 'Fechar as janelas nao encerra o StockLog. Use PARAR SISTEMA para interromper os servicos.' 8 $false $script:ColorMuted
$footerNote.Location = New-Object System.Drawing.Point(16, 18)
$footer.Controls.Add($footerNote)

# ---------------- Eventos dos botoes ----------------
$startButton.Add_Click({ Invoke-UiAction 'start' 'iniciar StockLog' })
$restartButton.Add_Click({
    $confirm = [System.Windows.Forms.MessageBox]::Show('Reiniciar PocketBase e API agora?', 'StockLog - Confirmar reinicio', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)
    if ($confirm -eq 'Yes') { Invoke-UiAction 'restart' 'reiniciar StockLog' }
})
$script:PauseButton.Add_Click({ Invoke-UiAction 'pause' 'pausar/retomar StockLog' })
$stopButton.Add_Click({
    $confirm = [System.Windows.Forms.MessageBox]::Show('Parar os servicos? Sera tentado um backup antes da parada. O gerenciador continuara aberto para permitir iniciar novamente.', 'StockLog - Confirmar parada', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
    if ($confirm -eq 'Yes') { Invoke-UiAction 'stop' 'parar StockLog' }
})
$updateButton.Add_Click({ Invoke-UiAction 'update' 'verificar atualizacoes no GitHub' })
$backupButton.Add_Click({ Invoke-UiAction 'backup' 'fazer backup do PocketBase' })
$diagnosticButton.Add_Click({ Invoke-UiAction 'diagnostic' 'executar diagnostico' })
$openSystemButton.Add_Click({
    try { Start-Process 'http://127.0.0.1:8083/' }
    catch { Add-UiLog ('Falha ao abrir o StockLog: ' + $_.Exception.Message) 'ERROR' }
})
$openPBButton.Add_Click({
    try { Start-Process 'http://127.0.0.1:8092/_/' }
    catch { Add-UiLog ('Falha ao abrir o painel PocketBase: ' + $_.Exception.Message) 'ERROR' }
})
$openLogsButton.Add_Click({
    if ($script:LogForm.IsDisposed) { return }
    $script:LogForm.Show()
    $script:LogForm.WindowState = 'Normal'
    $script:LogForm.BringToFront()
})
$shutdownButton.Add_Click({
    $confirm = [System.Windows.Forms.MessageBox]::Show('Encerrar o gerenciador e os servicos? O Auto-Deploy tentara concluir um backup antes de sair. Para apenas esconder a interface, feche as janelas.', 'StockLog - Encerrar tudo', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Warning)
    if ($confirm -eq 'Yes') {
        Invoke-UiAction 'shutdown' 'encerrar Auto-Deploy e servicos'
        $script:OverallValue.Text = 'ENCERRAMENTO SOLICITADO'
        $script:OverallValue.ForeColor = $script:ColorAmber
    }
})

# ---------------- Atualizacao automatica da interface ----------------
$script:StatusTimer = New-Object System.Windows.Forms.Timer
$script:StatusTimer.Interval = 3000
$script:StatusTimer.Add_Tick({ Refresh-ManagerStatus })
$script:LogTimer = New-Object System.Windows.Forms.Timer
$script:LogTimer.Interval = 650
$script:LogTimer.Add_Tick({ Refresh-ManagerLogs })
$script:LogForm.Add_Resize({
    $w = $script:LogForm.ClientSize.Width
    $h = $script:LogForm.ClientSize.Height
    $logHeader.Width = $w
    $script:LogBox.Width = $w
    $script:LogBox.Height = [Math]::Max(120, $h - 122)
    $logFooter.Location = New-Object System.Drawing.Point(0, ($h - 46))
    $logFooter.Width = $w
    $clearViewButton.Location = New-Object System.Drawing.Point(($w - 154), 8)
    $script:LogFilter.Location = New-Object System.Drawing.Point(($w - 154), 22)
    $script:LogPathLabel.Width = [Math]::Max(250, $w - 330)
})
$script:LogForm.Add_FormClosing({
    param($sender, $eventArgs)
    if (-not $script:ClosingAll) {
        $eventArgs.Cancel = $true
        $script:LogForm.Hide()
    }
})
$script:MainForm.Add_Resize({
    $w = $script:MainForm.ClientSize.Width
    $h = $script:MainForm.ClientSize.Height
    $header.Width = $w
    $body.Width = $w
    $body.Height = [Math]::Max(330, $h - 166)
    $footer.Location = New-Object System.Drawing.Point(0, ($h - 54))
    $footer.Width = $w
    $actionsPanel.Width = [Math]::Max(400, $w - 40)
})
$script:MainForm.Add_FormClosing({
    $script:ClosingAll = $true
    $script:StatusTimer.Stop()
    $script:LogTimer.Stop()
    if ($script:LogForm -and -not $script:LogForm.IsDisposed) { $script:LogForm.Close() }
})
$script:MainForm.Add_Shown({
    $script:StatusTimer.Start()
    $script:LogTimer.Start()
    Refresh-ManagerStatus
    Refresh-ManagerLogs
})

# Posiciona as janelas lado a lado quando ha espaco; em telas menores ficam parcialmente sobrepostas.
$working = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$script:MainForm.Location = New-Object System.Drawing.Point(($working.Left + 10), ($working.Top + 20))
$logWidth = [int][Math]::Min(850, [Math]::Max(650, $working.Width - 710))
$script:LogForm.Size = New-Object System.Drawing.Size($logWidth, 690)
$logX = $working.Left + 710
if (($logX + $script:LogForm.Width) -gt ($working.Left + $working.Width)) { $logX = $working.Left + [Math]::Max(300, $working.Width - $script:LogForm.Width) }
$script:LogForm.Location = New-Object System.Drawing.Point($logX, ($working.Top + 20))

Add-UiLog 'Central de Controle StockLog iniciada.' 'INFO'
Add-UiLog 'As metricas sao consultadas diretamente na API local; nenhum valor e simulado.' 'OK'
$script:LogForm.Show()
$script:MainForm.Add_Shown({ $script:LogForm.BringToFront() })
[System.Windows.Forms.Application]::Run($script:MainForm)

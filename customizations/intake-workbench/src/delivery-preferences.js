const auto = ['按业务建议', '業務に合わせて提案', 'Recommend for the workflow'];
const customUiScopes = ['actions', 'page', 'full'];
const nativeMobileOptions = {
  auto,
  none: ['无需专门交付手机画面', 'モバイル画面の個別対応は不要', 'No specific mobile deliverables'],
  native: ['使用原生手机画面', '標準のモバイル画面を使う', 'Use the native mobile interface'],
};

export const deliveryPresets = [
  {
    key: 'lockAfterReview',
    label: ['复核通过后锁定内容', '承認後は内容をロック', 'Lock content after approval'],
    useCase: [
      '适合交班或审批归档，复核后保留查阅权。',
      '引き継ぎや承認記録の保管に。承認後も閲覧できます。',
      'Keep handover and approval records readable after sign-off.',
    ],
    defaults: [
      '用原生流程划分可更正阶段和最终状态。到达最终状态后，指定普通角色可查看记录和历史。需要归档后更正时，明确授权角色。',
      'プロセス管理で修正可能な段階と最終状態を分けます。最終状態では指定の一般ユーザーはレコードと変更履歴を閲覧できます。確定後の修正が必要な場合は、担当できる役割を明示します。',
      'Use the native workflow to separate editable and final states. Designated regular roles can read final records and their history. If corrections are needed after archiving, specify the authorized role.',
    ],
    acceptance: [
      '用同一条记录验证复核前可更正，复核后普通角色仍可查阅且没有历史恢复入口。用当前修订尝试写入被拒后，回读状态、修订和内容。如使用历史恢复，核对它只恢复当前角色可编辑的字段，保留流程状态和执行者，并生成新修订。',
      '同じレコードで、承認前は修正でき、承認後は一般ユーザーが履歴を閲覧でき、復元操作が表示されないことを確認します。現行リビジョンで更新が拒否された後、状態、リビジョン、内容を確認します。履歴から復元する場合は、編集権限のあるフィールドだけが復元され、ステータスと作業者が維持され、新しいリビジョンが作られることを確認します。',
      'Verify on the same record that corrections work before approval and regular roles can read history without a restore control after approval. After an update using the current revision is rejected, check the status, revision, and content. If history is restored, verify that only fields editable by that role are restored, the workflow status and assignee stay the same, and a new revision is recorded.',
    ],
  },
  {
    key: 'mobileEvidenceFollowUp',
    label: ['手机补传照片，电脑复核', 'モバイルで写真を追加し、PCで確認', 'Add evidence photos on mobile and review on desktop'],
    useCase: [
      '适合巡查或返修现场补拍，原图需要保留，协调员只需查进度。',
      '巡回点検や再作業で写真を追加し、最初の写真も残す場合に。進捗だけ確認する担当にも対応します。',
      'For inspections or rework where staff add photos, preserve the original, and let coordinators track progress.',
    ],
    choices: { workflow: 'multi', permissions: 'role', mobile: 'native' },
    defaults: [
      '使用原生附件字段和退回补证流程。现场人员在原记录追加照片，复核员在电脑预览和下载。只查进度的岗位可以查看业务内容与状态，附件字段单独授权。Space 提供原生移动和桌面入口。',
      '標準の添付ファイルフィールドと差し戻しフローを使います。現場担当は同じレコードに写真を追加し、確認担当はPCで表示・ダウンロードします。進捗確認だけの担当には業務内容と状態を表示し、添付ファイルには別途アクセス権を設定します。モバイルとPCのスペース入口を案内します。',
      'Use a native attachment field and a workflow for returning a record for more evidence. Field staff add a photo to the same record and reviewers preview and download it on desktop. Configure attachment field access separately from progress and record access. Provide native mobile and desktop Space links.',
    ],
    acceptance: [
      '由普通整备员和复核员实测手机上传、电脑退回、手机保留第一张并追加第二张、电脑确认。使用同一记录 ID，分别下载原件并核对 SHA-256。用普通协调员从进度入口查看该记录，并核对页面及官方记录接口均不返回附件。确认后检查两个岗位待办。',
      '一般ユーザーで、モバイルでの写真登録、PCでの差し戻し、元の写真を残した2枚目の追加、PCでの確認まで試します。同じレコード番号で原本をダウンロードし、SHA-256を照合します。進捗確認担当で同じレコードを開き、画面とレコード取得APIのどちらからも添付ファイルが表示・返却されないことを確認します。完了後は両担当の作業一覧を確認します。',
      'As regular users, upload on mobile, return on desktop, keep the first photo while adding a second on mobile, and confirm on desktop. Verify the same record ID and match the SHA-256 of both downloads to their source files. As a regular coordinator, open the same record and check that neither the page nor the record API provides the attachment field. Check both work lists after confirmation.',
    ],
  },
  {
    key: 'freshReasonOnReturn',
    label: ['每次退回都填写本轮原因', '差し戻すたびに今回の理由を記録', 'Require a reason for each return'],
    useCase: [
      '适合现场在手机补查、复核员在电脑处理，且同一张单可能多次退回的流程。',
      '現場担当がモバイルで修正し、確認担当がPCで確認する業務で、同じレコードが複数回差し戻される場合に。',
      'For workflows where staff correct records on mobile, reviewers work on desktop, and the same record can be returned more than once.',
    ],
    choices: { workflow: 'multi', code: 'native', mobile: 'native' },
    defaults: [
      '使用原生流程和记录变更历史。退回前保存本轮原因，补查人读过原因后填写补查说明并清空当前原因，才能重提原单。当前原因留空时可以确认完成。交付分别提供原生移动 Space 和桌面 Space 入口，说明各岗位的待办列表和查历史的方法。',
      '標準のプロセス管理と変更履歴を使います。差し戻し前に今回の理由を保存し、修正担当は理由を確認して対応内容を記録し、理由欄を空にしてから同じレコードを再提出します。理由欄が空なら確認を完了できます。モバイルとPCそれぞれのスペースへの入口と、担当別の一覧および履歴の確認方法を案内します。',
      'Use the native workflow and record change history. Save the reason before returning the record. Before resubmitting the same record, the submitter reads the reason, records the correction, and clears the current reason field. Allow final approval with the field blank. Provide separate mobile and desktop Space links and explain where each role finds its work list and the record history.',
    ],
    acceptance: [
      '用两个普通岗位从手机和电脑各自入口，在同一记录 ID 上跑两轮退回和重提。保留旧原因时重提被挡，清空原因后可重提。第二轮空原因时网页和状态接口均拒绝退回，记录修订保持不变。填写本轮原因后退回成功。最终原因留空可确认，原记录历史可查两轮原因和动作，结案后从两岗位待办移除。',
      '役割の異なる一般ユーザー2名で、モバイルとPCの入口から同じレコードを2回差し戻して再提出します。前回の理由が残っている間は再提出できず、空にすると再提出できます。2回目に理由が空の場合は画面とステータス更新APIの両方で差し戻しが拒否され、リビジョンが変わらないことを確認します。今回の理由を保存すると差し戻せます。最終確認時は理由欄が空で完了でき、履歴から2回分の理由と操作が確認でき、両方の作業一覧から消えることを確かめます。',
      'Use two regular accounts from the mobile and desktop entry points. Run two returns and resubmissions on the same record ID. Verify that resubmission requires clearing the old reason. On the second review, check that the UI and status API block a return with no reason and leave the revision unchanged. Save a new reason and return the record again. Approve with a blank current reason, then verify both reasons and actions in the history and confirm the record leaves both work lists.',
    ],
  },
  {
    key: 'organizationAccess',
    label: ['各部门只看自己的记录，主管可临时跨区', '部門別に閲覧を制限し、責任者に一時的な横断閲覧を許可', 'Department-only access with temporary supervisor access'],
    useCase: [
      '适合共用一个 App 的门店、部门或展区。',
      '店舗・部門・エリアが同じアプリを使う場合に。',
      'For stores, departments, or areas that share one app.',
    ],
    defaults: [
      '按记录所属区域配置原生记录权限，用组织授予本区查阅，用静态组授予临时跨区只读。',
      'レコードの所属エリアごとにアクセス権を設定し、組織には担当エリアの閲覧権限、静的グループには一時的なエリア横断の閲覧権限を付与します。',
      'Set record access by area. Grant local read access through departments and temporary cross-area read access through a static group.',
    ],
    acceptance: [
      '用两个普通账号验证各只看本区，跨区直读被拒。主管入组后能跨区查阅、编辑被拒，退组后权限收回，应用配置与样本修订一致。需要网页验收时，建号后尽早用这三个账号分别试登录，再从交付 Space 实点各角色的列表和详情。',
      '一般ユーザー2名で、自エリアのレコードだけ表示され、エリア外のレコードを直接開けないことを確認します。責任者はグループ参加中のみ他エリアを閲覧でき、編集はできません。アプリ設定とサンプルのリビジョンも確認します。ブラウザーでの受入確認が必要な場合は、作成後早めにこの3アカウントで個別にログインを試し、納品スペースから各役割の一覧と詳細を確認します。',
      'Use two regular accounts to check local visibility and denied direct access across areas. Verify that the supervisor can read across areas while in the group, cannot edit, and loses access after removal. Compare the app settings and sample revisions with the baseline. If browser acceptance is required, try signing in with each of the three accounts soon after creation, then check each role’s list and record details from the delivery Space.',
    ],
  },
  {
    key: 'descendantOrganizationAccess',
    label: ['下级部门可查看上级部门的指定记录', '下位組織に上位組織の指定レコードの閲覧を許可', 'Let subdepartments read selected parent department records'],
    useCase: [
      '适合总部、区域和门店共用台账，指定通知需要沿组织层级下发的场景。',
      '本部・エリア・店舗が同じ台帳を使い、組織階層に沿って一部の案内を共有する場合に。',
      'For a shared ledger where selected notices need to reach departments below the publishing department.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      '先确认允许查阅的上级组织、下属范围和记录条件。仅为约定的原生记录规则开启「包括下级组织」，授予查阅，按岗位原有的写入范围配置应用权限。发布前记录当前规则及修订，交付 Space 提供台账、图表和撤回步骤。',
      '閲覧を許可する上位組織、下位組織の範囲、対象レコードの条件を確認します。対象の標準レコード権限だけで「下位組織を含む」を有効にして閲覧を許可し、編集などは各役割に必要なアプリ権限に従います。公開前の設定とリビジョンを控え、納品スペースに台帳、グラフ、解除手順を案内します。',
      'Confirm the parent department, the descendant scope and the record conditions. Enable Include subdepartments on the agreed native record rule only and grant read access. Set write permissions according to each role. Save the existing rule and revision before publishing, and include the ledger, chart and revocation steps in the delivery Space.',
    ],
    acceptance: [
      '用上级、直属下级、二级下级和旁支的普通账号，从 Space 对照列表、实时图表和原记录直达。开启前、开启后、恢复关闭各验一遍，确认各级显示与预期一致、旁支访问始终稳定。至少一个下级账号同时验证原会话刷新和重新登录，核对只读、原样本修订不变及恢复配置。',
      '上位組織、直下の組織、さらに一つ下の組織、別系統の組織の一般ユーザーで、納品スペースから一覧、リアルタイム集計、同じレコードの直接表示を確認します。有効化前、有効化後、無効に戻した後を比較し、別系統の閲覧範囲が変わらないことを確認します。下位組織の少なくとも1アカウントで更新と再ログインを試し、閲覧専用の範囲、サンプルのリビジョン、設定の復旧も確認します。',
      'Use ordinary accounts in the parent department, its child, its grandchild and a separate branch to check the Space list, live chart and original record links. Test before enablement, after enablement and after restoring the prior state. Verify that the separate branch’s access stays the same. For at least one descendant, test both refresh and a fresh sign-in. Verify read-only access, unchanged sample revisions and the restored setting.',
    ],
  },
  {
    key: 'csvOnboarding',
    label: ['按名单批量开户并补录缺项', '名簿から一括登録し、未登録分だけ再登録', 'Create users in bulk and retry missing accounts'],
    useCase: [
      '适合活动或门店开通一批普通账号。',
      'イベントや店舗で一般ユーザーをまとめて登録する場合に。',
      'For onboarding a group of regular users for a store or event.',
    ],
    defaults: [
      '用共通管理的用户 CSV，按登录名回读实际开户结果后仅补缺项，另外核对 Kintone 服务和空间成员身份。',
      '共通管理のユーザーCSVを使います。ログイン名で登録結果を確認し、不足分だけ登録します。kintoneの利用設定とスペースの所属も確認します。',
      'Use the Administration user CSV. Check the actual results by login name, then add any missing accounts. Check Kintone service access and Space membership.',
    ],
    acceptance: [
      '用含格式错误的虚构批次实测，回读失败状态和实际账号，补录后各登录名唯一，重算缺项为空。至少用一个补录成功的普通账号读取交付应用的样本。需要网页验收时，补录后尽早用该账号试登录，再从交付 Space 打开样本。',
      '書式エラーを含むテスト用CSVで、失敗の状態と登録済みのユーザーを確認します。補完後にログイン名の重複や不足がないことを確認します。再登録した一般ユーザーを少なくとも1名使い、納品アプリのサンプルを読み取ります。ブラウザーでの受入確認が必要な場合は、再登録後早めにそのアカウントでログインを試し、納品スペースからサンプルを開きます。',
      'Try a synthetic batch with a format error and check the failure status and actual accounts. After retrying the missing rows, verify all login names are unique and accounted for. Use at least one regular account created by the retry to read a sample in the delivered app. If browser acceptance is required, try signing in with that account soon after the retry, then open the sample from the delivery Space.',
    ],
  },
  {
    key: 'businessCsvImport',
    label: ['从 CSV 批量导入业务记录', 'CSVで業務レコードを一括登録', 'Import business records from CSV'],
    useCase: [
      '适合到货单、盘点清单等需要预览、确认和追查批次的业务。',
      '入荷明細や棚卸一覧など、事前確認と取込履歴が必要な業務に。',
      'For receipts, inventory counts, and other lists that need a preview and a batch history.',
    ],
    choices: { appStructure: 'multiple', code: 'custom' },
    defaults: [
      '在同一个 Space 放导入批次和业务台账，说明各自入口。桌面提供预览和确认，按原文件摘要识别批次，按业务键防止重复登记。先约定每批上限。结果不明时先回读批次和台账。',
      '同じスペースに取込履歴と業務台帳を置き、それぞれの入口を案内します。PC画面でプレビューと確定を行います。元ファイルのハッシュで取込を識別し、業務キーで重複登録を防ぎます。1回の上限を決め、結果が不明な場合は取込履歴と台帳を照合します。',
      'Put import batches and the business ledger in one Space and link to both. Provide preview and confirmation on desktop. Identify batches by the original file hash and prevent duplicate entries by business key. Set a batch limit and check the batch history and ledger if the result is unclear.',
    ],
    acceptance: [
      '用虚构 CSV 核对预览不入账，确认后能追到批次及实际记录。从另一会话重传原文件，只返回原批次，记录 ID 和数量不变。坏行、超限或确认前发生冲突时整批不写入。已有批次与台账不一致时指出异常行并禁止确认。',
      'テスト用CSVでプレビュー時には登録されず、確定後は取込履歴とレコードを追えることを確認します。別セッションで同じファイルを送っても同じ取込履歴が表示され、レコード番号と数量は変わりません。不正行、上限超過、確定前の競合は一括で拒否されます。既存の取込履歴と台帳が一致しない場合は該当行を示し、確定できないことを確認します。',
      'Verify that preview writes nothing and confirmation links the batch to the actual records. Re-upload the same file in another session and verify the original batch, record IDs, and quantities. Invalid rows, a file over the limit, or a conflict before confirmation must prevent the whole batch from writing. If an existing batch and ledger disagree, show the affected lines and block confirmation.',
    ],
  },
  {
    key: 'nativeSubtableCsvUpdate',
    label: ['用 CSV 补录已有记录的子表', 'CSVで既存レコードのテーブルを補記', 'Update existing subtable rows from CSV'],
    useCase: [
      '适合批量更正或追加已有交接单、盘点单的部分明细，保留现场已填的其它内容。',
      '引き継ぎ票や棚卸票の一部の明細を一括で訂正・追加し、現場で入力済みの内容を残したい場合に。',
      'For correcting or appending a few lines on existing handovers or inventory counts while preserving other entries made in the field.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      '以原记录编号和业务明细编号定位，从最新快照合并增量并生成目标子表的完整 CSV。导入前核对修订和实际待上传文件摘要，约定本批暂停编辑。只映射记录编号和目标子表全部字段，保留主字段及其它子表，交付恢复文件的生成方法。',
      '元のレコード番号と明細番号を使い、最新のスナップショットに差分を反映して対象テーブルの全行を含むCSVを作ります。対象レコードの編集を止め、読み込み前にリビジョンと実際に読み込むファイルのハッシュを確認します。レコード番号と対象テーブルの全項目だけを対応付け、テーブル外の項目や他のテーブルを残します。復元用ファイルの作り方も案内します。',
      'Match by original record number and business line ID. Merge changes into the latest snapshot to produce a CSV containing all rows and fields for the target table. Pause edits to the affected records and verify their revisions and the actual upload file hash. Map only Record Number and every field of the target table. Document how to generate the recovery file.',
    ],
    acceptance: [
      '用普通岗位实测，过期修订和错文件均拒绝，正确文件由台账员从原生入口导入。对照原记录编号、未改行、现场补记、其它子表及未入批记录。重复导入不新增重复明细，按原批次恢复后再重放。以业务明细编号核对内容，记录原生行 ID 的实际变化。',
      '一般ユーザーで、古いリビジョンや違うファイルが拒否され、台帳担当が標準画面から正しいファイルを読み込めることを確認します。元のレコード番号、変更対象外の行、現場での追記、別テーブル、対象外レコードを照合します。同じファイルを再度読み込んで明細が重複しないことを確認し、復元後に再適用します。明細番号で内容を照合し、標準の行IDの変化も記録します。',
      'Use regular role accounts to verify stale revisions and wrong files are rejected and that the ledger operator can import a valid file through the native screen. Check original record numbers, unchanged rows, onsite notes, other tables, and out-of-batch records. Repeat the import without duplicating lines, then restore and replay the batch. Compare contents by business line ID and record any changes in native row IDs.',
    ],
  },
  {
    key: 'guardedSubtableBatch',
    label: ['不停编辑时批量更正子表', '編集を止めずに複数レコードのテーブルを訂正', 'Batch-update subtables while people keep editing'],
    useCase: [
      '适合现场持续录入、台账员要同时更正多张旧单的业务。',
      '現場入力を続けながら、台帳担当が複数の既存レコードの明細をまとめて訂正する場合に。',
      'For ledger teams that need to correct several existing records while other staff continue entering data.',
    ],
    choices: { appStructure: 'multiple', code: 'custom', permissions: 'role' },
    defaults: [
      '在交付 Space 放业务台账和更正批次。提供可下载的 Excel 模板，按原工作表、行列指明错误。换文件、清除文件或修改批次号时撤销旧确认。预览记录修订与明细差异，确认时按预览修订将目标子表与唯一批次回执一次提交。普通更正只改值或追加，保留原行 ID。恢复从原回执生成，回执变化或生成失败时撤销旧确认。',
      '納品スペースに業務台帳と訂正履歴を置きます。ダウンロードできるExcelテンプレートを用意し、エラーは元のシート名、行、列を表示します。ファイルの差し替え、消去、バッチ番号の変更時に確定を無効にします。各レコードのリビジョンと明細の差分をプレビューし、そのリビジョンで対象テーブルと一意の取込履歴を一括登録します。既存の行IDを維持し、通常の訂正は値の変更と行の追加に限ります。元の履歴から復元し、参照先の変更や生成失敗時には確定を無効にします。',
      'Put the ledger and batch receipts in one delivery Space. Provide a downloadable Excel template and report errors by original sheet, row, and column. Invalidate confirmation when the file is replaced or cleared, or the batch number changes. Preview record revisions and line changes, then submit the target tables and a unique receipt in one transaction using those revisions. Preserve existing row IDs. Normal corrections can change values or add rows. Generate reversals from the original receipt and invalidate confirmation if the receipt changes or generation fails.',
    ],
    acceptance: [
      '用混有坏行的 Excel 样本实测，错误准确定位且整批不可提交。换文件立即撤销确认，读取过程中改批次号仍能读完。两普通会话预览两张后修改其中一张，确认平台整批拒绝且没有新回执。重新预览提交，核对现场补记、原行 ID 和其它子表。重登后改文件名和列顺序，同号同内容返回原回执，同号异内容拒绝。核对普通删除被拒、恢复生成失败清除确认，再用原回执恢复并重放。数量 0 以正式回读核对。',
      '有効行とエラー行が混在するExcelで、エラー位置が正しく表示され、バッチ全体を確定できないことを確認します。ファイルを替えると確定が無効になり、読込中にバッチ番号を変えてもファイルの読込が完了します。一般ユーザーの2セッションで、2件のプレビュー後に片方を編集し、一括処理が拒否されて履歴が増えないことを確認します。再プレビューして確定し、現場での追記、元の行ID、別テーブルを照合します。再ログイン後にファイル名と列順を変え、同じ番号と内容で元の履歴を開けること、同じ番号で異なる内容は拒否されることを確認します。通常処理での削除と復元生成失敗後の確定を拒否し、元の履歴から復元・再適用します。数量0は保存したレコードを読み直して確認します。',
      'Use an Excel sample containing valid and invalid rows. Check the error locations and verify the entire file is blocked. Confirm that replacing a file invalidates confirmation at once and that changing the batch number during reading still lets the file finish loading. Use two regular sessions to preview two records, edit one, and verify whole-batch rejection without a receipt. Preview again, confirm, and check onsite notes, original row IDs, and the untouched table. After signing in again, rename the file and reorder columns. The same batch number and content open the original receipt. Different content with that number is rejected. Verify that ordinary deletion and confirmation after a failed reversal are blocked, then restore from the original receipt and replay. Read back the saved quantity of zero.',
    ],
  },
  {
    key: 'roleSpecificLists',
    label: ['各岗位从自己的待办列表开始', '担当ごとに専用の作業一覧から始める', 'Give each role its own work list'],
    useCase: [
      '适合共用一个 App、查找条件和优先顺序不同的岗位。',
      '同じアプリを使いながら、担当ごとに確認条件や優先順が異なる業務に。',
      'For teams that share an app and need different filters and sort orders.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      'Space 首页链接各岗位的原生待办和全部记录。按岗位配置列与排序，按记录的可见范围单独授权。全部记录入口保留已完成项。',
      'スペースのトップに担当別の作業一覧と全レコードへのリンクを置きます。担当ごとに列と並び順を設定し、レコードの公開範囲に合わせて権限を設定します。全レコードでは完了済みの項目も閲覧できます。',
      'Link each role’s native work list and the All Records view from the Space home. Configure columns and sorting for each role, and grant access by record visibility. Completed items remain in All Records.',
    ],
    acceptance: [
      '用两个普通账号分别登录，在列表和详情页核对当前账号。实点各岗位入口，核对列顺序、排序和可见记录。用全部记录打开已完成的共用记录，并验证对方私有记录的直达链接被拒。',
      '一般ユーザー2名で個別にログインし、一覧と詳細で現在のユーザーを確認します。各担当の一覧で列、並び順、表示レコードを確認します。全レコードで完了済みの共有レコードを開き、他担当の非公開レコードへの直接アクセスが拒否されることを確認します。',
      'Sign in separately as each regular user and check the active account on list and detail pages. Open each role’s view and verify its columns, sort order, and visible records. Open a completed shared record in All Records and verify that a direct link to the other role’s private record is denied.',
    ],
  },
  {
    key: 'nativeCategoryBackfill',
    label: ['给旧台账补分类，按岗位查阅', '既存の台帳にカテゴリーを付け、担当別に閲覧', 'Categorize existing records and browse by role'],
    useCase: [
      '适合保留现有巡查或物料台账，给旧记录补上可多选的分类。',
      '巡回点検や物品の台帳をそのまま使い、既存のレコードに複数のカテゴリーを付けたい場合に。',
      'For inspection or materials ledgers that need one or more categories on existing records.',
    ],
    choices: { code: 'native', permissions: 'role' },
    defaults: [
      '在原生设置中建立类别树，按记录权限配置各岗位的可见范围。从台账导出记录编号，用原生文件导入补分类，只映射记录编号和类别。多个类别在同一 CSV 单元格内换行。Space 首页说明类别和全部记录的入口。',
      '標準設定でカテゴリーツリーを作り、レコードのアクセス権で各担当の閲覧範囲を設定します。台帳からレコード番号を出力し、標準のファイル読み込みでレコード番号とカテゴリーだけを対応付けます。複数のカテゴリーは、CSVの同じセル内で改行して指定します。スペースのトップでカテゴリーと全レコードの開き方を案内します。',
      'Configure the native category tree and use record permissions to define what each role can read. Export record numbers from the ledger, then map only Record Number and Categories in the native file import. Put multiple categories on separate lines in one CSV cell. Explain how to open categories and All Records from the Space home.',
    ],
    acceptance: [
      '用同一文件导入两次，核对原记录编号、总数、业务字段和多个类别均符合预期。留一条不参与导入的对照记录，核对修订保持。用两个普通岗位打开同一类别并核对各自可见记录及直达权限。按原类别值恢复后再导入，核对原记录可重新分类。',
      '同じファイルを2回読み込み、元のレコード番号・件数・業務項目・複数のカテゴリーを照合します。読み込み対象外のレコードを1件残し、リビジョンが維持されることも確認します。一般ユーザー2名で同じカテゴリーを開き、表示されるレコードと直接アクセス時の権限を確認します。元のカテゴリーに戻した後、再度読み込んで分類できることを確かめます。',
      'Import the same file twice and verify the original record numbers, record count, business fields, and multiple categories. Keep one control record out of the file and check that its revision stays the same. Open the same category as two regular roles and verify their visible records and direct-link access. Restore the original category values, then re-import and verify that the same records are categorized again.',
    ],
  },
  {
    key: 'sharedCatalog',
    label: ['共用资料目录，登记时按编号带出', '共通のマスターを番号で参照して登録', 'Fill in records from a shared catalog'],
    useCase: [
      '适合器材、商品或门店资料由专人维护，登记时反复使用。',
      '備品、商品、店舗などのマスターを担当者が管理し、登録時に繰り返し使う業務に。',
      'For equipment, products, or sites whose catalog details are maintained centrally and reused when creating records.',
    ],
    choices: { appStructure: 'multiple' },
    defaults: [
      '在同一个交付 Space 放资料目录和业务登记两个 App。目录按唯一编号维护，登记单用原生 Lookup 带出所需资料。Space 首页说明两个 App 的用途和入口。目录由专人维护时，给登记员目录及编号字段的读取权限，并允许登记员在业务 App 中使用 Lookup。',
      '同じ納品スペースにマスターアプリと登録アプリを置きます。マスターを一意の番号で管理し、登録時に標準のルックアップで必要な項目を取得します。スペースのトップに用途と入口を案内します。マスターの管理担当と登録担当が異なる場合は、登録担当にマスターとキー項目の閲覧権限を付与し、登録アプリでルックアップを使えるようにします。',
      'Put the catalog and entry apps in the same delivery Space. Give catalog items unique codes and use a native Lookup to copy the needed details. Explain each app and link to it on the Space home. When the catalog has dedicated maintainers, give entry staff read access to the catalog and its key field, and let them use the Lookup in the entry app.',
    ],
    acceptance: [
      '更新目录后，旧单保留已带出的值。新单取到更新后的值，旧单主动重取后沿用同一记录 ID。输入不存在的编号时保存被拒。目录和登记岗位分开时，用普通登记员从交付 Space 确认目录只读，并实测取值后保存业务单。',
      'マスターの更新後、既存レコードには取得済みの値が残り、新規レコードは更新後の値を取得できることを確認します。既存レコードで再取得してもレコード番号は変わらず、存在しない番号では保存できません。担当が分かれる場合は、登録担当のアカウントで納品スペースを開き、マスターが閲覧専用で、取得した値を登録アプリで保存できることを確認します。',
      'After changing the catalog, verify that existing entries retain the copied values. A new entry retrieves the updated values, and refreshing an existing entry keeps its record ID. Verify that an unknown code prevents saving. When roles differ, sign in as entry staff, confirm the catalog is read-only, and use the Lookup to save an entry from the delivery Space.',
    ],
  },
  {
    key: 'archivedCatalogSnapshot',
    label: ['在办可重取主档，归档保留原值', '対応中はマスターを再取得し、完了時の値を保持', 'Refresh open records and preserve archived values'],
    useCase: [
      '适合器材、商品或门店主档会调整，办理中的记录要使用新资料，结案后还需要查到当时确认的值。',
      '備品、商品、拠点などのマスターが変わる業務に。対応中のレコードでは最新情報を取得し、完了済みのレコードでは確定時の値を残します。',
      'For changing equipment, product, or site catalogs where open work can use new data and completed records must retain the values confirmed at the time.',
    ],
    choices: { appStructure: 'multiple', workflow: 'approval', permissions: 'role' },
    defaults: [
      '用原生 Lookup 保存本单值，用关联记录显示现行主档，并在详情标明两处用途。经办只读主档，可重取和保存在办单。复核人归档后，用状态对应的记录权限保留经办的查看权并禁止编辑。Space 提供目录、在办及归档入口。',
      '標準のルックアップでレコードに値を保存し、関連レコード一覧に現在のマスターを表示します。詳細画面ではそれぞれの用途を明示します。登録担当はマスターを閲覧でき、対応中のレコードで再取得して保存できます。確認担当が完了にした後は、ステータスに応じたレコードのアクセス権で登録担当の閲覧を許可し、編集を禁止します。スペースにマスター、対応中、完了済みの入口を用意します。',
      'Copy the saved values with a native Lookup and display the current master in Related Records. Label both clearly. Let operators read the master and refresh open records. Once the reviewer archives a record, apply status-based record permissions so operators can read it and cannot edit it. Link to the catalog, open work, and archived records from the Space.',
    ],
    acceptance: [
      '更新主档后，用普通经办从在办单重取并保存，再从归档原单打开现行主档。另开一张在办单的原生编辑页，重取后暂不保存，由另一普通复核会话归档同一记录，然后实点旧页保存。再用该经办按当前归档修订提交与在办正例等效的有效更新。核对两次拒绝之后原 ID、保存值、状态、归档历史和修订。',
      'マスター更新後に一般の登録担当が対応中のレコードで再取得して保存し、完了済みの元レコードから現在のマスターを開きます。別の対応中レコードは標準編集画面で再取得して保存せず、別セッションの一般の確認担当が同じレコードを完了してから、登録担当が開いたままの画面で保存します。同じ登録担当が、対応中のレコードで成功した更新と同じ内容を、完了済みの現在のリビジョンを指定して送ります。両方の更新が拒否された後、レコード番号、保存値、ステータス、履歴、リビジョンを確認します。',
      'After updating the master, have a regular operator refresh and save an open record, then open the current master from an archived record. In another open record, fetch new values in the native edit form and leave it unsaved. Have a regular reviewer in another session archive that same record, then click Save in the old form. As the operator, try the same valid update that worked on open work using the archived record’s current revision. After both attempts are denied, verify the original record ID, saved values, status, archive history, and revision.',
    ],
  },
  {
    key: 'equipmentRepairHistory',
    label: ['从设备档案查看报修历史', '機器台帳から修理履歴を確認', 'View repair history from an equipment record'],
    useCase: [
      '适合设备由多个门店共用，门店在手机报修，维修人员处理时需要查这台设备的历史。',
      '複数の拠点で機器を共用し、モバイルで修理を依頼して、修理担当者がその機器の履歴を確認する業務に。',
      'For shared equipment where staff report faults on mobile and technicians look up the equipment’s repair history.',
    ],
    choices: { appStructure: 'multiple', permissions: 'role', mobile: 'native' },
    defaults: [
      'Space 内分别放设备档案和报修 App。档案使用唯一设备编号，报修通过 Lookup 选设备。设备详情用原生关联记录列表按编号显示报修单号和最新状态。报修 App 按岗位和门店设置记录权限。',
      'スペース内に機器台帳アプリと修理依頼アプリを用意します。台帳の機器番号は一意にし、依頼時にルックアップで機器を選びます。機器の詳細では、標準の関連レコード一覧に機器番号が一致する修理依頼の番号と最新のステータスを表示します。修理依頼アプリで担当と拠点ごとにレコードのアクセス権を設定します。',
      'Put the equipment register and repair requests in separate apps in one Space. Give each equipment record a unique ID and select it in repair requests with a lookup. On the equipment detail page, use native related records to show matching requests and their current status. Set record permissions by role and site in the repair app.',
    ],
    acceptance: [
      '普通门店用约定的手机入口报修，在手机和电脑设备卡都点开同一报修编号。用同名不同编号的设备和同设备下无权查看的报修分别核对关联范围与权限。维修岗打开受限单核对后，将新报修结案；门店重新打开两端设备卡，都应显示同一张单已结案。记录使用的设备和入口。',
      '拠点の一般ユーザーが合意したモバイルの入口から修理を依頼し、モバイルとPCの機器詳細から同じ依頼番号を開きます。名称は同じで番号が異なる機器と、同じ機器でも閲覧権限のない依頼を使い、関連付けとアクセス権をそれぞれ確認します。修理担当者は閲覧制限のある依頼を開いて確認し、新しい依頼を完了します。拠点のユーザーが両方の画面を開き直し、同じ依頼が完了済みと表示されることを確かめます。利用した端末と入口を記録します。',
      'As a regular site user, file a repair request from the agreed mobile entry point and open the same request from the equipment record on mobile and desktop. Check a same-name item with a different ID and a restricted request for the same equipment. Have a technician open the restricted request and close the new one. Reopen the equipment record as the site user on both devices and verify that the same request now shows as closed. Record the device and entry point.',
    ],
  },
  {
    key: 'nativeAppTemplate',
    label: ['复用现有应用的表单和列表', '既存アプリのフォームと一覧を再利用', 'Reuse an existing app’s form and views'],
    useCase: [
      '适合把一个原生 App 或一组相互关联的 App 交给另一门店或项目使用。',
      '他の拠点やプロジェクトで、標準機能で作ったアプリや関連する複数のアプリを再利用する場合に。',
      'For reusing one app or a set of linked apps built with native features at a new site or project.',
    ],
    choices: { code: 'native' },
    defaults: [
      '从授权的已发布 App 下载原生模板，核对包含的 App。原 ZIP 放入本单的受控证据目录，在新私有 Space 导入同一份文件。分别保存来源基线和导入后的初始读回，再为新岗位配置权限和流程作业者。',
      '許可された公開済みアプリから標準テンプレートをダウンロードし、含まれるアプリを確認します。元のZIPを依頼ごとのアクセス管理された場所に保存し、新しい非公開スペースに同じファイルを読み込みます。元の設定と、読み込み直後の設定を別々に保存してから、新しい役割のアクセス権とプロセスの作業者を設定します。',
      'Download a native template from an authorized published app and check which apps it includes. Save the original ZIP in the order’s restricted evidence folder and import that same file into a new private Space. Save the source baseline and the initial import readback separately before configuring access and process assignees for the new roles.',
    ],
    acceptance: [
      '从交接路径重新打开 ZIP 并核对 SHA-256。对照源 App 核对字段、布局和列表，确认新 App 初始为零条记录。有 Lookup 和关联记录列表时，在任何手工配置前核对双向引用是否已指向新 App ID。发布新权限后，用普通账号从 Space 实测关联、保存和受限记录的访问拒绝。收尾用原基线核对来源。',
      '引き継ぎ先からZIPを開き直し、SHA-256を確認します。元のアプリとフィールド、レイアウト、一覧を比較し、新しいアプリの初期レコード数が0件であることを確認します。ルックアップと関連レコード一覧を使う場合は、手作業で設定を変える前に、双方向の参照先が新しいアプリIDになっているか確認します。権限反映後は、一般ユーザーでスペースから参照と保存を行い、制限対象へのアクセスが拒否されることを確認します。最後に、元のアプリを開始前の記録と照合します。',
      'Reopen the ZIP from the handoff location and verify its SHA-256. Compare fields, layout, and views with the source and confirm each new app starts with zero records. If the apps use Lookup and Related records, check both references point to the new app IDs before editing any settings. After publishing permissions, use a regular account to open and save records from the Space and verify that access to a restricted record is denied. Check the source again against the original baseline.',
    ],
  },
  {
    key: 'roleScopedNativeExport',
    label: ['指定岗位导出明细和汇总', '指定の担当だけが明細と集計を出力', 'Allow designated roles to export records and totals'],
    useCase: [
      '适合多个岗位共看一份台账，只有指定岗位可下载明细或实时汇总。',
      '複数の担当で同じ台帳を閲覧し、指定の担当だけが明細やリアルタイム集計を出力する場合に。',
      'For teams that share a ledger and need only designated roles to download records or live totals.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      '分别配置应用的文件导出权限、记录查看权限和字段查看权限。用原生列表和实时图表复用同一业务筛选条件。Space 说明哪些岗位可以导出和从哪里打开列表或图表。',
      'アプリのファイル書き出し権限、レコードの閲覧権限、フィールドの閲覧権限を個別に設定します。標準の一覧とリアルタイムグラフには同じ業務上の絞り込み条件を使います。スペースに、書き出せる担当と一覧・グラフへの入口を記載します。',
      'Configure the app’s export permission, record visibility, and field visibility separately. Apply the same business filter to the native record list and live chart. In the Space, explain who can export and where to find each view.',
    ],
    acceptance: [
      '用可导出和仅可查看的两个普通账号核对同一批记录。仅可查看的岗位在明细和图表均无法启动导出。下载并解析实际 CSV，核对筛选前后的记录编号、不可见的记录和字段、实时汇总的分组与数量。用能查看更广范围的管理员文件做对照，确认样本修订未变。',
      '書き出しができる一般ユーザーと閲覧のみの一般ユーザーで、同じレコードを確認します。閲覧のみの担当は一覧とグラフの両方で書き出しを開始できないことを確認します。実際のCSVを取得し、絞り込み前後のレコード番号、閲覧できないレコードとフィールド、リアルタイム集計の分類と数値を照合します。閲覧範囲の広い管理者のファイルと比較し、サンプルのリビジョンが変わっていないことを確認します。',
      'Compare the same records as two regular users, one with export permission and one with view access only. Verify that the viewer cannot start an export from either records or the chart. Download and parse the CSV files, checking IDs with and without the filter, restricted rows and fields, and live totals by group. Compare with an administrator’s files and confirm the sample revisions stayed unchanged.',
    ],
  },
  {
    key: 'permissionAwareReport',
    label: ['实时图表按查看权限汇总', '閲覧権限に応じてリアルタイム集計', 'Live totals scoped to the viewer’s access'],
    useCase: [
      '适合门店或展区共用图表，各自查看有权读取的汇总和明细。',
      '店舗やエリアでグラフを共有し、それぞれ閲覧できるレコードの集計と明細を確認する場合に。',
      'For stores or areas that share a chart and need totals and drilldowns within their own access.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      '发布一张原生实时柱图，关闭定期汇总。用图表条件筛选业务数据，按记录权限限制各岗位的可见范围。',
      '標準のリアルタイム縦棒グラフを公開し、定期レポートは無効にします。グラフの集計条件で対象を絞り、レコードのアクセス権で担当ごとの閲覧範囲を設定します。',
      'Publish one native live column chart with periodic reporting disabled. Filter the business data in the chart and use record permissions to set each role’s visibility.',
    ],
    acceptance: [
      '回读正式图表设置，确认定期汇总关闭。管理员和普通查看者分别从交付 Space 打开图表，逐组核对汇总值，并点击每组查看实际记录编号。验证一条可读但被报表筛掉的记录，以及一条符合条件但无权读取的记录。汇总字段有限制时，用无字段权限的普通账号确认有权记录仍可查阅、图表无汇总值。默认列表有自定义筛选时，加入一条符合报表条件但在默认列表范围外的样本，确认下钻仍能找到它。',
      '公開済みのグラフ設定で定期レポートが無効であることを確認します。管理者と一般の閲覧者が納品スペースからグラフを開き、グループごとに集計値と、クリックして開いた明細のレコード番号を確認します。閲覧可能で集計対象外のレコードと、集計条件に該当する閲覧権限のないレコードも確認します。集計フィールドに制限がある場合は、フィールドの閲覧権限がない一般ユーザーで、許可されたレコードは開ける一方、グラフに集計値が表示されないことを確認します。初期表示の一覧に独自の絞り込みがある場合は、その一覧には表示されずグラフの条件を満たすサンプルが、明細で表示されることを確認します。',
      'Check the published chart settings for disabled periodic reporting. As an administrator and a regular viewer, open the chart from the delivery Space, compare each group’s total, and click each group to verify its record IDs. Include one readable record excluded by the chart filter and one matching record excluded by permissions. If the aggregate field is restricted, sign in as a regular user without access to that field and verify that an allowed record opens and the chart shows no total. If the default view applies a custom filter, check that the drilldown still includes a matching record outside that view.',
    ],
  },
  {
    key: 'nativeMobileIntake',
    label: ['手机登记，电脑跟进', 'モバイルで登録し、PCで対応', 'Mobile entry, desktop follow-up'],
    useCase: [
      '适合在现场登记，再从电脑查找待跟进记录和核对数量。',
      '現場で登録し、PCで対応待ちのレコードや件数を確認する業務に。',
      'For recording items on-site, then finding open items and checking totals on a desktop.',
    ],
    choices: { mobile: 'native' },
    defaults: [
      '在同一 App 用原生手机表单登记。Space 首页提供手机入口、待跟进列表、全部记录和分组计数报表。待跟进列表和报表使用相同的状态筛选。',
      '同じアプリの標準モバイルフォームで登録します。スペースのトップにモバイル入口、対応待ち一覧、全件一覧、グループ別の件数グラフを置きます。対応待ち一覧とグラフには同じ状態の絞り込みを使います。',
      'Use the native mobile form in the same app. Link to mobile entry, open items, all records, and the grouped count chart from the Space home. Use the same status filter for open items and the chart.',
    ],
    acceptance: [
      '用普通账号从登录页进入 Space，从约定的手机入口保存一条待跟进记录。手机和电脑列表打开同一记录 ID。比较保存前后的报表，该组增加 1、其他组不变，点击柱条可找到新增记录。确认一条已完成样本只在全部记录中出现，记录实际设备和入口。',
      '一般ユーザーでログイン画面からスペースに入り、合意したモバイル入口で対応待ちのレコードを1件保存します。モバイルとPCの一覧で同じレコード番号を開きます。保存の前後で該当グループだけが1件増え、棒をクリックすると追加したレコードが見つかることを確認します。完了済みのサンプル1件が全件一覧にだけ表示されることを確認し、使った端末と入口を記録します。',
      'Sign in as a regular user and open the Space. Save one open item through the agreed mobile entry point. Open the same record ID from the mobile and desktop lists. Compare chart totals before and after. One group increases by exactly one, other groups stay unchanged, and clicking the bar reveals the new record. Check that one completed sample appears only in All records. Record the device and entry point used.',
    ],
  },
  {
    key: 'nativeCalendarRescheduling',
    label: ['手机登记，按日历调整巡检排期', 'モバイルで登録し、カレンダーで点検日を調整', 'Log inspections on mobile and reschedule on the calendar'],
    useCase: [
      '适合现场人员登记巡检，排程员在电脑改期，各岗位按日期找待巡检记录并按月核数。',
      '現場担当者が点検予定を登録し、日程担当者がPCで日付を変更し、各担当が日別の予定と月別の件数を確認する業務に。',
      'For field staff who log inspections, schedulers who change dates on desktop, and teams who track open work by date and count it by month.',
    ],
    choices: { mobile: 'native', permissions: 'role' },
    defaults: [
      '用同一个原生日期字段配置日历、月列表和按月实时计数图表，日历卡片显示业务编号。三处沿用同一待巡检状态条件。按岗位配置查看和改期权限，在 Space 提供手机、电脑、月列表和图表入口，写明恢复原日期的方法。',
      '同じ標準の日付フィールドをカレンダー、月別一覧、月別のリアルタイム件数グラフに使い、カレンダーには管理番号を表示します。すべて同じ点検待ちの条件で絞り込みます。役割ごとに閲覧と日程変更の権限を設定します。スペースからモバイル、PC、月別一覧、グラフへ案内し、元の日付に戻す方法を記載します。',
      'Use the same native date field in the calendar, monthly lists, and live monthly count chart. Show the business reference on calendar cards and apply the same open-status filter to all three. Set role access for viewing and rescheduling. In the Space, link to mobile, desktop, monthly lists, and the chart, and explain how to restore the original date.',
    ],
    acceptance: [
      '用普通岗位账号在手机登记一条，电脑改到下月后再恢复原日期。每次从两端实际点开对应日期格，核对旧日期格移出、新日期格打开同一记录 ID。用已知样本核对两个月列表、图表计数和下钻记录编号。确认已完成项只在全部记录中可见，受限岗位直达越区记录被拒。记录实际设备和入口。',
      '一般ユーザーがモバイルで1件登録し、PCで翌月に変更してから元の日付に戻します。その都度両方の画面で日付を開き、変更前の日付から消え、変更後の日付から同じレコード番号を開けることを確認します。既知のサンプルで両月の一覧、グラフの件数、明細のレコード番号を照合します。完了済みのサンプルが全件一覧だけに表示され、権限外のレコードを直接開けないことを確認します。使った端末と入口を記録します。',
      'As regular users, create one record on mobile, move it to the next month on desktop, and restore its original date. Open the actual day cells on both interfaces after each change and verify that the record leaves the old day and opens with the same ID on the new day. Compare both monthly lists and chart totals, then verify the record IDs in each drilldown. Confirm that the completed sample appears only in All records and that direct access outside a role’s scope is denied. Record the devices and entry points used.',
    ],
  },
  {
    key: 'mobileQueueNativeReview',
    label: ['手机查待办，电脑原生复核', 'モバイルで確認待ちを探し、PCの標準画面で確認', 'Find open items on mobile and review on desktop'],
    useCase: [
      '适合现场频繁按编号找待办，主管回电脑复核并核对分组数量的业务。',
      '現場で番号から確認待ちの記録を探し、担当者がPCで確認してグループ別の件数を照合する業務に。',
      'For field teams that look up open items by number and reviewers who check records and grouped totals on desktop.',
    ],
    choices: { appStructure: 'single', workflow: 'approval', permissions: 'role', code: 'custom', ui: 'native', mobile: 'dedicated' },
    defaults: [
      '只定制手机待办入口，支持编号查找和分页。保留原生录入、详情、电脑复核和图表。按记录权限返回本岗位可读数据。Space 首页给出手机待办、原生备选入口、电脑列表和图表，原生手机列表可返回待办。复核动作只授权给复核员。',
      'モバイルの確認待ち画面だけをカスタマイズし、番号検索と追加読み込みを用意します。登録、詳細、PCでの確認、グラフは標準画面を使います。レコードの閲覧権限に従って表示します。スペースのトップからモバイルの確認待ち、標準モバイル一覧、PC一覧とグラフに移動できます。標準モバイル一覧から確認待ち画面に戻れます。確認アクションは確認担当者に限ります。',
      'Customize only the mobile work queue, with exact-number search and pagination. Keep native entry, details, desktop review, and charts. Use record permissions for the queue. Link the mobile queue, native mobile fallback, desktop work list, and chart from the Space. Let users return to the queue from the native mobile list. Restrict the review action to reviewers.',
    ],
    acceptance: [
      '用两个普通岗位核对编号查找和原生详情权限。实点两个窄屏尺寸，检查长文本换行与原生入口往返。手机新增一条，电脑从原生列表复核同一记录 ID。图表分组先增加 1、复核后恢复原数，实点下钻核对新单和较早记录。复核后手机待办移除新单，从原生全部可读仍能打开。记录设备和入口，说明移除手机版自定义后的原生用法。',
      '2つの一般ユーザーで番号検索と標準詳細画面の閲覧範囲を確認します。2つの狭い画面幅で長い文章の折り返しと標準一覧との往復を確認します。モバイルで1件追加し、PCの標準一覧から同じレコード番号を確認します。グループの件数が1件増え、確認後に元に戻ることを確かめます。グラフをクリックして追加レコードと古い対象レコードを照合します。確認後はモバイルの確認待ちから外れ、標準の全件一覧で開けることを確認します。端末と入口を記録し、モバイルのカスタマイズを外した後の標準画面の使い方を案内します。',
      'Use two regular roles to check number search and access to native record details. At two narrow viewport sizes, verify that long text wraps and users can move between the queue and the native list. Add an item on mobile and review the same record ID from the native desktop list. Its chart group increases by one and returns to baseline after review. Drill down to check the new record and older matching records. The reviewed item leaves the mobile queue and remains available in the native all-records list. Record the devices and entry points tested, and document the native workflow after removing the mobile customization.',
    ],
  },
  {
    key: 'nativeGroupedForm',
    label: ['手机填多行明细，电脑补备注', 'モバイルで明細を入力し、PCで補足を追記', 'Enter line items on mobile, add notes on desktop'],
    useCase: [
      '适合现场逐项检查，回到电脑后核对明细、补写交接信息。',
      '現場で項目ごとに点検し、PCで明細の確認や引き継ぎ事項の追記を行う業務に。',
      'For checking items on site, then reviewing details and adding handover notes on a desktop.',
    ],
    choices: { mobile: 'native' },
    defaults: [
      '必填的基本信息放在最前，两项在电脑端同行。用独立的原生表格逐行填明细，选填内容放在末尾的默认收起分组。Space 首页提供手机录入和电脑核对入口。',
      '先頭に基本の必須項目を置き、PCでは2項目を横に並べます。明細には標準テーブルを使い、任意項目は末尾の初期状態で閉じたグループにまとめます。スペースのトップにモバイル入力とPC確認の入口を置きます。',
      'Put required basic fields first, with two side by side on desktop. Use a native table for line items and a collapsed group at the end for optional details. Link to mobile entry and desktop review from the Space home.',
    ],
    acceptance: [
      '用普通账号从约定的手机入口实测必填提示、加行和保存，记录实际设备和入口。电脑列表打开同一记录，核对两行顺序和值，展开分组补写备注。提交后确认记录 ID、原明细和行顺序一致，并读回已发布布局。',
      '一般ユーザーで合意したモバイル入口から、必須項目の警告、行追加、保存を確認し、端末と入口を記録します。PCの一覧で同じレコードを開いて2行の並びと値を確認し、グループを開いて備考を追記します。保存後にレコード番号、明細、行順、公開済みレイアウトを確認します。',
      'As a regular user, check the required-field message, adding a row, and saving through the agreed mobile entry point. Record the device and entry point. Open the same record on desktop, check both rows and their order, then add a note in the group. Verify the record ID, line items, row order, and published layout after saving.',
    ],
  },
  {
    key: 'nativeAppLocalization',
    label: ['中日英共用同一应用', '中・日・英で同じアプリを使う', 'Share one app in Chinese, Japanese, and English'],
    useCase: [
      '不同语言的同事可以用自己的语言录入，并在同一清单里交接工作。',
      '表示言語が異なる担当者も、それぞれの言語で同じ一覧に登録・引き継ぎができます。',
      'Colleagues can enter and hand off records in one list using their preferred language.',
    ],
    defaults: [
      '用 Kintone 原生多语言设置翻译应用名、字段、下拉选项和列表名。用户用个人显示语言切换，Space 首页说明入口。若交付包括流程或图表，同时翻译状态、动作、作业者须知和图表名。约定缺译时显示的默认词条。',
      'kintone標準の多言語化でアプリ名、フィールド、選択肢、一覧名を翻訳します。利用者は個人設定の表示言語を切り替えます。スペースのトップに手順を案内します。プロセス管理やグラフを納品する場合は、ステータス、アクション、作業者への指示、グラフ名も翻訳します。未翻訳時に表示する既定の名称を確認します。',
      'Use Kintone’s native localization for app names, fields, dropdown options, and view names. Users change their personal display language. Add directions to the Space home. If the delivery includes a workflow or charts, localize statuses, actions, assignee instructions, and chart names. Agree on the default text for untranslated labels.',
    ],
    acceptance: [
      '由两个普通账号分别用日语和英语保存记录。切换中、日、英，从同一个筛选列表打开同一记录 ID，核对待处理名单、完成项和原始备注。若交付包括流程或图表，用两个普通角色跨语言办理同一记录，核对中文历史、实际缺译回落，以及三语待办和图表在办理前后的记录和计数。',
      '一般ユーザー2名が日本語と英語でそれぞれレコードを保存します。中国語、日本語、英語に切り替えて同じ絞り込み一覧から同じレコード番号を開き、対応待ち一覧、完了済みの項目、元の備考を確認します。プロセス管理やグラフが対象の場合は、表示言語が異なる一般ユーザーで同じレコードを引き継ぎます。中国語の履歴、未翻訳箇所の既定表示、処理前後の一覧とグラフの件数を三言語で確認します。',
      'Have two regular users save records in Japanese and English. Switch between Chinese, Japanese, and English, open the same record ID from the same filtered view, and verify the open items, completed items, and original note. If the delivery includes a workflow or charts, have two regular roles hand off the same record across languages. Check the Chinese history, the actual fallback for an untranslated label, and the list contents and chart counts before and after the action in all three languages.',
    ],
  },
  {
    key: 'approvedRecordHandoff',
    label: ['放行后从申请带入执行单', '承認済みの申請から実行記録を作成', 'Start an execution record from an approved request'],
    useCase: [
      '适合申请和执行由不同应用管理，执行人员需要带入已确认的申请信息。',
      '申請と実行を別のアプリで管理し、実行担当者が確認済みの申請情報を引き継ぐ場合に。',
      'For separate request and execution apps where staff need to carry over approved request details.',
    ],
    choices: { appStructure: 'multiple' },
    defaults: [
      '用原生 App Action 在可转单的申请详情打开执行草稿，带入来源编号和业务字段。执行说明由经办人填写。发单时明确一张申请可对应几张执行单，以及来源编号能否改写。有复核或观察岗位时，分别设定动作使用名单和目标 App 的新增权限。',
      '標準のアプリアクションで、引き継ぎ可能な申請の詳細から実行記録の下書きを開きます。申請番号と対象項目をコピーし、担当者が実行内容を入力します。申請1件につき作成できる実行記録数と、申請番号を変更できるかを決めます。確認担当者や閲覧者がいる場合は、アクションの利用対象と転記先アプリのレコード追加権限をそれぞれ設定します。',
      'Use a native app action to open an execution draft from an eligible request, copying its ID and agreed fields. Staff enter the execution notes. Agree how many execution records each request can create and whether staff may change the source ID. If the workflow includes reviewers or observers, configure who can use the action and who can add records in the destination app.',
    ],
    acceptance: [
      '从 Space 用指定账号打开两张应用。核对可转单和未放行记录的按钮、约定字段的带入，以及取消后无新增。补齐说明并保存，按来源编号查回执行单，再核对原申请的 ID、修订和内容。用各岗位的普通账号核对按钮是否可见。无目标新增权限的岗位若看得到按钮，实点核对页面反馈，再确认目标拒绝新增、记录数不变。若只准转一次，另验第二次提交被拒，并覆盖实际允许的创建入口。',
      'スペースから指定のアカウントで両方のアプリを開きます。転記できる申請と未承認の申請でのボタン表示、合意した項目の引き継ぎ、キャンセル時にレコードが作成されないことを確認します。実行内容を入力して保存し、申請番号で検索して、元の申請の番号、リビジョン、内容が保たれることを確認します。役割ごとの一般ユーザーでボタンの表示を確認します。転記先の追加権限がない役割にも表示される場合は、押したときの画面を確認し、追加が拒否されてレコード件数が変わらないことを確かめます。1件だけ許可する場合は、利用できる作成経路で2回目の保存が拒否されることを確認します。',
      'Open both apps from the Space using the agreed account. Check button visibility on eligible and ineligible requests, verify the field copies, and cancel to confirm no record was created. Save after completing the notes, find the execution record by source ID, and check the original request’s ID, revision, and data. Check button visibility with each regular user role. If a role without permission to add records can see the button, click it and verify the destination refuses the new record and its record count stays the same. If only one transfer is allowed, verify that a second save is rejected through the permitted creation paths.',
    ],
  },
  {
    key: 'shiftTaskHandoff',
    label: ['换班时移交未办任务', '交代時に未完了の作業を引き継ぐ', 'Hand off open tasks at shift change'],
    useCase: [
      '适合现场轮班，接班人需要在待办里接到上一班尚未办完的事项。',
      '当番が交代するときに、前の担当者の未完了作業を引き継ぐ場合に。',
      'For rotating shifts that need the incoming team to take over open tasks.'
    ],
    defaults: [
      '用原生流程和值班组分派新任务，按记录的当前执行者授予处理权限。换班时更新值班组，再核对并逐条改派已有待办。Space 写明谁可以改派，以及双方从哪里查找待办。',
      '標準のプロセス管理で当番グループに新しい作業を割り当て、現在の作業者にレコードの処理権限を付与します。交代時は当番グループを更新し、既存の未完了作業を確認して個別に作業者を変更します。スペースに変更できる担当者と双方の確認先を記載します。',
      'Use the native process and duty group to assign new work. Grant access based on the current assignee. At shift change, update the group, then check and reassign existing open tasks. Document who can reassign work and where both shifts can find their tasks in the Space.',
    ],
    acceptance: [
      '用两名普通账号核对换组前已分派和换组后新分派的两条记录。逐条改派后，接班人能从待办打开原记录并结案，交班人的原待办消失，直达和受限写入被拒；对照同一记录的编号、内容、修订和历史。',
      '一般ユーザー2名で、グループ変更前に割り当てたレコードと変更後に割り当てたレコードを確認します。作業者の変更後、新しい担当者が自分の作業一覧から同じレコードを開いて完了でき、前の担当者の一覧から消え、直接の閲覧と書き込みが拒否されることを確認します。レコード番号、内容、リビジョン、履歴を照合します。',
      'Use two regular accounts to check one task assigned before the group update and another assigned after it. After explicitly reassigning the open task, verify that the incoming shift can open and close the same record from its own work list. Check that the task leaves the outgoing shift’s list and that direct reads and restricted writes are denied. Compare the record ID, data, revision, and history.',
    ],
  },
  {
    key: 'nativeOwnerReminder',
    label: ['到期只提醒负责人', '期限が来たら担当者にだけ通知', 'Remind only the owner when due'],
    useCase: [
      '适合每条记录有到期日和负责人，到期仍待处理时需要站内提醒。',
      'レコードごとに期限と担当者が決まっていて、期限時点で未対応ならアプリ内通知を送りたい場合に。',
      'For records with a due date and an owner who needs an in-app reminder if the work is still open.',
    ],
    defaults: [
      '使用原生到期提醒。按业务时区和商定的时点触发，筛出待处理记录，收件人取该记录的负责人字段。确认负责人有该记录的查看权限，并在 Space 写明待办列表和通知入口。',
      '標準のリマインダー通知を使用します。業務のタイムゾーンと合意した時刻を設定し、対応待ちのレコードを対象に、担当者フィールドのユーザーへ通知します。担当者にレコードの閲覧権限があることを確かめ、対応待ち一覧と通知の入口をスペースに案内します。',
      'Use a native reminder at the agreed time in the business time zone. Filter for open records and take the recipient from the record’s owner field. Confirm the owner can read the record, and link to the open list and notifications from the Space.',
    ],
    acceptance: [
      '用两个普通账号在未来时点实测。触发前核对两人的通知基线和样本权限。触发后，可读的待处理样本只给负责人发一条，点击打开同一记录。已完成项、非收件人及无查看权限的负责人均无本轮提醒。后续再查一次是否多发，并记录实收时间和发布修订。',
      '一般ユーザー2名で、未来の時刻に実際の通知を確認します。通知前に両者の通知一覧とサンプルの閲覧権限を確認します。閲覧できる対応待ちのサンプルは担当者に1件だけ届き、通知から同じレコードを開けることを確かめます。完了済みの項目、通知対象外のユーザー、閲覧権限のない担当者には今回の通知が届かないことを確認します。後から重複がないか再確認し、受信時刻と公開リビジョンを記録します。',
      'Test a future trigger with two regular users. Check both notification baselines and sample permissions before it fires. For a readable open sample, verify that only its owner receives one notification and that it opens the same record. Check that completed samples, other users, and owners without read access receive no reminder from this run. Check again for duplicates and record the observed delivery time and published revision.',
    ],
  },
  {
    key: 'nativeDispatchNotifications',
    label: ['新单通知调度，紧急单通知负责人', '新規は受付担当、緊急は担当者に通知', 'Notify dispatch of new records and owners of urgent work'],
    useCase: [
      '适合报修和现场服务。调度员需要知道每张新单，处理人需要知道自己负责的紧急待办。',
      '修理依頼や現場対応に。受付担当は新規依頼を、担当者は自分の緊急対応待ちを確認します。',
      'For repairs and field service where dispatch needs every new request and owners need their own urgent open work.',
    ],
    choices: { permissions: 'role' },
    defaults: [
      '使用原生应用通知，仅在新增时通知调度员。另设记录条件通知，筛选紧急且待处理的记录，收件人取负责人字段。确认负责人有相应记录的查看权限。在 Space 提供待处理列表、紧急列表和站内通知入口说明。',
      '標準のアプリ通知で、新規登録時に受付担当へ通知します。別途レコードの条件通知を設定し、緊急かつ対応待ちのレコードを対象に、担当者フィールドのユーザーに通知します。担当者のレコード閲覧権限を確かめます。スペースに対応待ちと緊急の一覧、アプリ内通知の確認方法を案内します。',
      'Use a native app notification for new records and send it to dispatch. Use a separate record condition for urgent open work and take the recipient from the owner field. Confirm the owner can read the record. Link to both work lists and explain where to find in-app notifications from the Space.',
    ],
    acceptance: [
      '使用普通岗位账号新增普通、可读紧急和越区紧急三条记录，再把普通单改为紧急。调度员收到三条新增通知，编辑后无新通知。负责人收到可读紧急单和转为紧急的原单；越区直达被拒，非收件人仍可看其有权记录。核对全部和与我相关两页、记录 ID、岗位列表与图表计数。',
      '一般ユーザーで通常、閲覧可能な緊急、担当者に閲覧権限がない緊急の3件を登録し、通常のレコードを緊急に変更します。受付担当は新規の3件を受信し、編集時に新たな通知は届きません。担当者は閲覧可能な緊急の2件を受信します。権限外のレコードへの直接アクセスは拒否され、通知対象外の閲覧者は権限内のレコードを閲覧できます。「すべて」と「自分宛」、レコード番号、役割別一覧およびグラフの件数を確認します。',
      'Use regular roles to create a routine record, a readable urgent record, and an urgent record the owner cannot access. Then change the routine record to urgent. Verify three creation notices and no edit notice for dispatch, two readable urgent notices for the owner, denied direct access to the restricted record, and no notices for a reader outside the recipient list. Check All and To Me, destination record IDs, the role-specific lists, and chart counts.',
    ],
  },
  {
    key: 'nativeRecordTitleChange',
    label: ['在通知和搜索中显示好认的业务标题', '通知と検索に分かりやすい業務名を表示', 'Show recognizable record titles in notifications and search'],
    useCase: [
      '适合同名设备、门店或事项需要靠场馆、门店和业务编号区分的台账。',
      '同名の機器や案件を、拠点名や管理番号で見分けたい台帳向け。',
      'For ledgers with similar-looking entries that users need to distinguish by site and reference number.',
    ],
    defaults: [
      '选一个本岗位可读的原生字段作为记录标题，带上地点和业务编号。发布前保留原设置及应用修订。Space 说明台账用途、通知和搜索入口，以及恢复原记录标题的方法。',
      '各担当が閲覧できる標準フィールドに拠点名と管理番号を含め、レコードタイトルに指定します。公開前の設定とアプリのリビジョンを控え、スペースに台帳の用途、通知と検索の入口、元のタイトルに戻す手順を案内します。',
      'Use a native field the intended roles can read as the record title. Include the site and business reference number. Save the current setting and app revision before publishing. Explain the ledger, notification and search entry points and how to restore the original title in the Space.',
    ],
    acceptance: [
      '用各岗位的普通账号，以相同搜索词核对改版前后、恢复后的搜索、详情页标题及原记录 ID。先观察旧通知和点击结果，再单独触发新通知，核对发出时的标题及访问范围。分别记下配置发布与业务更新的修订，确认只切换标题时原记录未变。',
      '各担当の一般アカウントで同じ検索語を使い、切り替え前後と復旧後の検索結果、詳細画面のタイトル、元のレコード ID を確認します。既存通知とそのリンク先を先に確認し、次に新しい通知を発生させて、送信時のタイトルと閲覧範囲を確認します。設定公開と業務更新のリビジョンを分けて記録し、タイトル設定の切り替えだけでは元のレコードが変わらないことを確かめます。',
      'As ordinary users, use the same search term before the change, after it, and after restoration. Compare search results, detail-page titles and original record IDs. Check existing notices and their links before triggering a new notice, then verify the title when sent and the visibility of the linked record. Record the settings and business-write revisions separately and verify that changing the title leaves the original records intact.',
    ],
  },
  {
    key: 'nativeAppReferenceReview',
    label: ['改主档前，查清哪些应用在用', 'マスター変更前に他のアプリへの影響を確認', 'Check which apps rely on a master before changing it'],
    useCase: [
      '适合多个应用共用设备、商品或客户主档，准备改字段或引入新版引用的场景。',
      '複数のアプリで機器、商品、顧客のマスターを共有し、フィールドや参照先を変更する場合に。',
      'For equipment, product, or customer masters shared by several apps when fields or references are about to change.',
    ],
    defaults: [
      '先从主档的原生应用引用页找候选应用，再逐个读正式和草稿的字段设置，记录 Lookup 和关联记录的来源、字段代码及修订。另查原生应用操作的目标和映射。Space 说明各应用用途、普通入口和恢复步骤。',
      'まずマスターの標準画面で参照元のアプリを確認し、各アプリの公開済み設定と下書きを比較して、ルックアップと関連レコード一覧の参照先、フィールドコード、リビジョンを控えます。アプリアクションの転記先と項目の対応も別途確認します。スペースに各アプリの用途、一般ユーザーの入口と復旧手順を記載します。',
      'Start with the master app’s native list of referencing apps. Read both published and draft field settings for each candidate and record the sources, field codes, and revisions for Lookup and Related Records. Check native App Action destinations and mappings separately. In the delivery Space, explain each app, the regular-user entry points, and the recovery steps.',
    ],
    acceptance: [
      '在专用应用分别验证保存草稿、放弃、发布和恢复。逐阶段对照主档引用页与正式和草稿配置。用普通账号从同一记录打开实际关联目标，核对命中记录 ID；实测 Lookup 和应用操作的目标，取消新增演练。恢复后复核关联字段完整设置、应用操作和固定记录。',
      '専用アプリで下書きの保存、破棄、公開、復旧を順に試し、各段階でマスターの参照元画面と公開済み設定、下書きを照合します。一般ユーザーで同じレコードから関連レコードを開き、実際のレコード番号を確認します。ルックアップとアプリアクションの転記先を確認し、新規登録はキャンセルします。復旧後は関連レコード一覧の設定全体、アプリアクション、固定サンプルを確認します。',
      'In dedicated apps, save, discard, publish, and restore a trial change. Compare the master’s reference page with live and draft settings at each step. As a regular user, open the actual related record from the same source record and check its ID. Verify Lookup and the App Action destination, then cancel the trial creation. After recovery, verify the complete Related Records field settings, the action, and the fixed sample records.',
    ],
  },
  {
    key: 'nativeViewChangeRecovery',
    label: ['保留列表设置基线，出错可恢复', '一覧設定の変更前を控え、問題時に復旧', 'Keep a view baseline for recovery'],
    useCase: [
      '适合定期调整岗位列表的团队。发布后若有待办消失，维护人需要确认改了哪项筛选，并恢复原入口。',
      '担当別の一覧を定期的に更新するチームに。公開後に対応待ちの項目が消えた場合に、変更された条件を確認して元の一覧を復旧します。',
      'For teams that regularly update work lists and need their maintainers to identify and reverse a filter change if open work disappears.',
    ],
    defaults: [
      '发布前保存正式列表的 ID、筛选、列序、排序和应用修订。保留全部记录入口。维护人用原生应用设置历史核对时间、操作者和设置类别，用正式与草稿设置核定实际筛选差异。在 Space 说明维护入口、普通岗位入口和恢复步骤。',
      '公開前に正式環境の一覧ID、絞り込み条件、列順、ソート順、アプリのリビジョンを控えます。全件一覧への入口を残します。保守担当者は標準の設定変更履歴で日時、操作したユーザー、設定の分類を確認し、公開済みの設定と下書きを照合して変更箇所を特定します。スペースに保守担当者と一般ユーザーの入口、復旧手順を記載します。',
      'Before publishing, save the live view ID, filter, column order, sort order, and app revision. Keep an all-records entry. Have the maintainer read the native app settings history for time, actor, and category, then compare live and draft settings to identify the actual filter change. Document the maintainer and regular-user entry points and recovery steps in the Space.',
    ],
    acceptance: [
      '在专用 App 保存并放弃一个测试筛选草稿，再发布同样的筛选并恢复。用普通账号逐阶段打开同一列表，核对命中记录以及遗漏项能否通过全部记录打开。用管理员核对历史新增摘要和相应配置差异，实测普通账号直达历史受限。恢复后核对原视图 ID、其它设置及固定记录的内容和修订。',
      '専用アプリでテスト用の絞り込み条件を保存して破棄し、同じ条件を公開してから復旧します。一般ユーザーで各段階の同じ一覧を開き、表示されるレコードと、絞り込まれたレコードを全件一覧から開けることを確認します。管理者は履歴に追加された概要と設定差分を照合し、一般ユーザーが履歴を直接開けないことを確認します。復旧後は一覧ID、他の設定、サンプルの内容とリビジョンを確認します。',
      'In a dedicated app, save and discard a test filter draft, then publish that same filter and restore the original. As a regular user, open the same list after each step and check its membership and whether omitted items still open from All records. As an administrator, compare new history entries with the corresponding settings diffs. Verify that direct history access is denied to the regular user. After recovery, verify the original view ID, other settings, and fixture contents and revisions.',
    ],
  },
  {
    key: 'nativeReadOnlyApiToken',
    label: ['给外部系统只读数据入口', '外部連携に読み取り専用のデータ入口を用意', 'Give an external system read-only data access'],
    useCase: [
      '适合外部工具查询一个 App 的资料或业务记录。需要先明确哪些记录可以通过这个入口读取。',
      '外部ツールが一つのアプリの資料や業務レコードを参照する場合に。連携から参照できるレコードの範囲を事前に決めます。',
      'For integrations that look up reference data or records from one app. Decide up front which records the integration can read.',
    ],
    defaults: [
      '用原生 App API 令牌，只开查看记录。分别确认令牌和普通账号的读取范围，再确定对外读取哪些数据。保存配置后更新 App。凭据通过约定的受控方式交接，交付说明记录用途、管理人和撤销路径。',
      'アプリ標準のAPIトークンを使い、レコード閲覧だけを許可します。トークンと一般ユーザーで閲覧範囲を個別に確認してから、連携するデータを決めます。設定を保存してアプリを更新します。認証情報は合意した方法で受け渡し、用途、管理担当者、失効手順を記録します。',
      'Use a native App API token with record viewing only. Check the actual scope of the token and of a regular account before deciding what the integration may read. Save and publish the app settings. Hand over credentials through the agreed secure channel and document the purpose, owner, and revocation steps.',
    ],
    acceptance: [
      '用同两条虚构记录分别测试普通账号和只读令牌，记录实际读取范围。用令牌尝试更新一条样本，核对请求被拒且内容和修订保持。删除演练令牌并更新 App，复测旧令牌读取失败、普通账号仍可查阅获准的样本。证据只记录 App 修订、记录 ID、状态码和错误码。',
      '同じ2件のテストレコードで一般ユーザーと閲覧専用トークンの参照範囲を確かめます。トークンによる更新が拒否され、内容とリビジョンが保持されることを確認します。検証用トークンを削除してアプリを更新し、旧トークンでは参照できず、一般ユーザーは許可されたレコードを引き続き閲覧できることを確かめます。記録には公開リビジョン、レコード番号、HTTPステータス、エラーコードを残します。',
      'Use the same two test records to compare a regular account with the read-only token. Check that the token cannot update a sample and that the data and revision remain unchanged. Remove the trial token and publish, then verify the old token fails while the regular account still reads its allowed sample. Keep app revisions, record IDs, HTTP statuses, and error codes as evidence.',
    ],
  },
  {
    key: 'existingTableRowCountPlugin',
    label: ['保存时自动统计明细行数', '保存時に明細行数を自動集計', 'Count detail rows when a record is saved'],
    useCase: [
      '适合装箱、盘点或检查清单，桌面用户保存表单时需要把子表行数写入数值字段。',
      '梱包、棚卸し、点検の一覧で、PCから保存したときにテーブルの行数を数値フィールドに記録する場合に。',
      'For packing, inventory, or inspection records that need the detail row count stored when a desktop user saves the form.',
    ],
    choices: { plugin: 'consider' },
    defaults: [
      '从官方来源核对现成插件的版本、插件 ID 和目标应用。系统管理限定使用许可后，在应用绑定并配置来源子表和目标数值字段，再更新应用。交付说明提供桌面入口、启用配置和从应用移除的方法。',
      '公式配布元で既存プラグインのバージョン、プラグインID、対象アプリを確認します。システム管理で利用範囲を設定し、対象アプリで元のテーブルと書き込み先の数値フィールドを指定してアプリを更新します。PCでの利用、設定、アプリからの取り外し手順を案内します。',
      'Verify the existing plug-in version, plug-in ID, and target app. Limit use in system administration. Add it to the app, choose the source table and destination number field, then publish. Document the desktop entry point and the steps to enable or remove it from the app.',
    ],
    acceptance: [
      '由普通用户保存三行明细，核对计数 3。删至一行后重存，核对计数 1、同一记录和保留行 ID。移除插件并更新应用，再建两行确认计数仍为默认 0，核对旧单仍为 1。记录启用和移除的正式修订及实际绑定应用。',
      '一般ユーザーが明細3行を保存し、行数3を確認します。同じレコードを1行に減らして保存し、行数1、元のレコード番号と残った行IDを確かめます。プラグインを外してアプリを更新し、明細2行の新規レコードは初期値0、既存レコードは1のままになることを確認します。各公開リビジョンと実際に追加されたアプリを記録します。',
      'As a regular user, save three detail rows and verify a count of 3. Keep one row and save again, then check a count of 1, the same record ID, and the retained row ID. Remove the plug-in and publish. Confirm a new two-row record keeps the default 0 and the old record keeps 1. Record both published revisions and the apps that have it attached.',
    ],
  },
  {
    key: 'uniqueBusinessNumber',
    label: ['同一业务编号只登记一次', '同じ業務番号は一度だけ登録', 'Allow one record per business ID'],
    useCase: [
      '适合多人登记展品、设备或点位，业务编号在同一应用内唯一。',
      '複数の担当者が展示品、機器、区画を登録し、同じアプリ内で業務番号を一意にする場合に。',
      'For teams registering items, equipment, or locations where business IDs are unique within one app.',
    ],
    defaults: [
      '把业务编号设为必填的单行文本，启用原生禁止重复。提交结果不明时先按原编号查询。确为另一条业务时才使用空闲编号。',
      '業務番号を必須の文字列（1行）にし、標準の重複禁止を有効にします。登録結果が不明な場合は元の番号で検索し、別の案件に限り未使用の番号を使います。',
      'Use a required single-line text field with native duplicate prevention. If a submission outcome is unclear, look up the original ID first. Use an unused ID for a separate business item only.',
    ],
    acceptance: [
      '用同一个未使用编号发出两条在途时间重叠的新建请求，核对恰好一条成功，失败方得到重复提示。按编号回读只保留成功记录。再验证原生表单把另一条记录改成已占用编号时无法保存。',
      '同じ未使用の番号で、応答待ち時間が重なる2件の作成リクエストを送ります。1件だけ成功し、もう一方で重複エラーになることを確認します。番号で検索して成功した1件だけが残り、別のレコードを同じ番号に変更しても標準フォームでは保存できないことを確認します。',
      'Send two create requests with the same unused ID so their in-flight intervals overlap. Verify that exactly one succeeds, the other reports a duplicate, and lookup returns only the winning record. Check that the native form rejects changing another record to the same ID.',
    ],
  },
  {
    key: 'protectConcurrentEdits',
    label: ['多人编辑时保护已保存的改动', '同時編集で先に保存した変更を保護', 'Protect saved changes during concurrent edits'],
    useCase: [
      '适合交接或共用台账中多人可能打开并修改同一条记录。',
      '引き継ぎや共有台帳で、複数の担当者が同じレコードを開いて編集する場合に。',
      'For handovers or shared registers where multiple people can edit the same record.',
    ],
    defaults: [
      '使用原生编辑的版本保护。通过 API 更新时提交读取到的修订号。旧版本提交被拒后，打开最新版核对差异，只补写仍需保留的改动。',
      '標準編集画面の競合チェックを使います。APIで更新する場合は読み取ったリビジョンを送信します。旧版の保存が拒否されたら最新版を開き、差分を確認して必要な変更だけ追記します。',
      'Use the native edit form’s conflict protection. For API updates, send the revision that was read. If a stale update is rejected, open the latest version, compare the changes, and apply only the remaining edits.',
    ],
    acceptance: [
      '从同一修订打开两个编辑页。先保存一方，再提交旧稿，核对旧稿被拒且第一份改动保留。打开最新版补录后核对同一记录和历史。若使用同一 App 的批量更新 API，再验证一条修订过期时整批无写入，回读后用各条新修订重试。',
      '同じリビジョンから編集画面を2つ開き、一方を保存してから古い画面で保存します。古い変更が拒否され、先に保存した変更が残ることを確認します。最新版へ追記した後は同じレコードと履歴を確認します。同じアプリで一括更新APIを使う場合は、1件でも旧リビジョンなら全件更新されず、各レコードを読み直した後に再試行できることも確認します。',
      'Open two editors on the same revision. Save the first, then check that saving the stale draft is rejected and the first edit remains. Apply the remaining edit to the latest revision and verify the same record and its history. If the app uses the batch update API, check that one stale revision leaves the entire request unapplied, then reread the revisions and retry.',
    ],
  },
  {
    key: 'protectSharedStock',
    label: ['最后一件库存只发给一单', '在庫が残り1点なら1件だけ出庫', 'Issue the last unit only once'],
    useCase: [
      '适合多个领料或借用申请争用同一件备件、物料或设备，每张申请只办理一次发放。',
      '複数の払出・貸出申請が同じ部品や備品を取り合い、申請ごとの出庫が1回の場合に。',
      'For competing requests for the same item or equipment, with one issue per request.',
    ],
    choices: { appStructure: 'multiple', code: 'custom', concurrency: 'protect' },
    defaults: [
      '把库存更新、申请状态和出库流水作为一次提交。用原申请编号查询已有流水，结果不明时先回读库存和流水。缺料的申请保留待处理并显示补货后的操作。',
      '在庫の更新、申請ステータスの変更、出庫履歴の登録を一括で確定します。結果が不明な場合は申請番号で出庫履歴を検索し、在庫も確認します。在庫不足の申請は対応待ちのまま残し、補充後の操作を案内します。',
      'Commit the stock update, request status, and issue history together. If the outcome is unclear, look up the original request in the issue history and check stock. Keep unfilled requests open and show what to do after replenishment.',
    ],
    acceptance: [
      '从正式入口用两个独立会话各领同一物料 1 件，初始库存为 1，记录两笔请求实际重叠。恰好一单成功，另一单提示缺料。回读库存为 0，只有一条流水关联成功单。旧页面重提后仍返回原结果；刷新后确认成功单在历史中，对缺料单重试，再核对库存和流水。',
      '在庫が1点の品目を、納品後の画面から独立した2つのセッションで1点ずつ出庫します。リクエストの応答待ち時間が重なり、1件だけ成功し、もう一方に在庫不足が表示されることを確認します。在庫は0、成功した申請に紐づく出庫履歴は1件です。古い画面で再送して元の結果を確認し、画面更新後は履歴と在庫不足の再試行結果を確認します。',
      'From the delivered entry point, use two independent sessions to request one unit of an item with stock of one. Record that the requests overlap. Exactly one succeeds and the other reports a shortage. Read back zero stock and one issue entry linked to the winning request. Retry from a stale page, then refresh, check the original result in history, and retry the unfilled request. Check stock and issue history again.',
    ],
  },
  {
    key: 'nativeSpaceConsolidation',
    label: ['把已有应用归入交付空间', '既存アプリを納品先スペースにまとめる', 'Bring existing apps into one delivery space'],
    useCase: [
      '适合整理已有应用，继续沿用原记录和使用入口。',
      '既存のアプリを整理し、今のレコードとリンクを使い続けたい場合に。',
      'For organizing existing apps while keeping their records and entry links.',
    ],
    defaults: [
      '先核对现有应用、记录链接、引用关系及两边空间的成员。用原生所属空间设置移动原 App，交付首页说明各应用的用途。为迁移保留移回路径。',
      '事前にアプリ、レコードへのリンク、参照関係、両スペースのメンバーを確認します。標準の所属スペース設定で既存のアプリを移し、納品先のトップで各アプリの用途を案内します。元のスペースに戻す手順も残します。',
      'Check the existing apps, record links, dependencies, and membership in both spaces. Move the existing apps with the native space setting. Explain each app on the delivery space home and document how to move it back.',
    ],
    acceptance: [
      '逐段回读应用归属、原 App 和记录编号。用普通账号核对同一旧链接的可访问范围和实际还在使用的引用或转单。使用获授权的样本实测移回后权限恢复，最终从交付空间跑一次正式操作。',
      '各段階で所属スペースと元のアプリ・レコード番号を確認します。一般ユーザーで同じ旧リンクの閲覧範囲と、実際に使う参照や転記を確認します。許可されたサンプルで移動を戻してアクセス権の復旧を確認し、最後に納品先スペースから通常操作を試します。',
      'Check app placement and original app and record IDs at each stage. Use regular accounts to verify access through the same old links and test the lookups or transfers in use. Rehearse the move back with authorized samples to verify access recovery, then run the regular workflow from the delivery space.',
    ],
  },
  {
    key: 'nativeWorkflowCutover',
    label: ['审批改版时接续旧待办', '承認フロー変更時に処理中の申請を引き継ぐ', 'Finish open requests through an approval change'],
    useCase: [
      '适合修改正在使用的审批流程，让在办件继续由原岗位处理，新申请走新版流程。',
      '運用中の承認フローを変更し、処理中の申請は従来の担当者が引き継ぎ、新規申請は新しいフローで進める場合に。',
      'For changing a live approval process while existing requests stay with their current assignees and new requests follow the updated route.',
    ],
    defaults: [
      '发布前保存同一 App 的流程设置、在办和已归档样本。为新申请启用新入口，为旧在办保留原状态、办理动作和待办视图。按岗位说明两条路线，旧待办清零后撤下 Space 首页的旧快捷入口。需要回退时，先核对新版各状态的在办数。恢复新申请的旧提交入口，保留新版在办的状态、执行者、动作和视图。',
      '公開前に同じアプリのプロセス設定と、処理中・完了済みのサンプルを記録します。新規申請には新しい経路を使い、処理中の申請には従来のステータス、アクション、一覧を残します。担当者別に案内し、旧フローの未処理件数がゼロになってからスペースのトップにある旧リンクを外します。切り戻す場合は、新フローの各ステータスに残る申請を先に数えます。新規申請の入口を旧フローに戻し、処理中の申請には新フローのステータス、作業者、アクション、一覧を残します。',
      'Before publishing, capture the same app’s process settings and samples of open and archived requests. Enable the new route for new requests. Keep the legacy status, action, and worklist available to current assignees. Explain both routes by role, then remove the old shortcut from the space home when its queue reaches zero. To roll back, first count open requests in each new status. Restore the legacy submission route for new requests. Keep the updated states, assignees, actions, and worklists for requests already on the new route.',
    ],
    acceptance: [
      '发布后先回读原记录编号、状态、作业者、修订和历史。用普通岗位分别走完旧件和新件，检查待办和可用动作。旧待办清零后，从 Space 首页验证新入口，并用原链接打开旧视图和历史。回退演练中，先用正式回读核对原记录和历史保持，再用普通岗位确认新申请只走旧路线、新版存量仍可逐段办理。新版待办清零后撤首页快捷入口，并验证原视图和已归档历史仍可打开。',
      '公開後に元のレコード番号、ステータス、作業者、リビジョン、履歴を確認します。一般ユーザーで旧申請と新申請をそれぞれ処理し、一覧と利用できるアクションを確認します。旧フローの未処理件数がゼロになったら、スペースのトップから新しい入口を開き、元のリンクから旧一覧と履歴も確認します。切り戻しの演習では、公開後にレコードと履歴に変化がないことを確認します。一般ユーザーで新規申請が旧経路に入り、新フローの処理中案件をそれぞれ完了できることを試します。新フローの待ち件数がゼロになってからトップのリンクを外し、元の一覧と完了済みの履歴を開きます。',
      'After publishing, check the original record IDs, statuses, assignees, revisions, and history. Use regular role accounts to finish old and new requests and verify their worklists and available actions. Once the legacy queue is empty, open the active links from the space home and use the original links to open the old view and history. In a rollback rehearsal, read back the original records and history after publishing. Use regular roles to verify that new requests follow the legacy route and open requests on the new route can finish. When the new queue is empty, remove its space shortcut and verify the original worklist links and archived history.',
    ],
  },
  {
    key: 'nativePreviewRelease',
    label: ['先预演，再发布新版', '動作テストをしてから新版を公開', 'Test the draft before publishing'],
    useCase: [
      '适合给正在使用的应用改表单、算式或转单动作，先用虚构数据试跑。',
      '運用中のアプリのフォーム、計算式、転記を変更する前に、テストデータで動作確認する場合に。',
      'For changes to forms, formulas, or record transfers that need a rehearsal with sample data.',
    ],
    defaults: [
      '保留正式版和草稿的修订，管理员从「测试此应用」预演。Lookup 使用正式参照数据。跨 App 动作打开目标后，按实际去向区分取消和保存，保存演练样本时使用已授权的测试目标。',
      '公開版と設定中のリビジョンを記録し、管理者が「アプリの動作テスト」で試します。ルックアップは運用中の参照先を使います。別アプリに転記する場合は画面の遷移先を確認し、許可されたテスト用アプリでキャンセルと保存を試します。',
      'Record the live and draft revisions, then rehearse with an administrator in the app’s native test environment. Lookups use live reference data. For app actions, check the actual destination and test cancel and save against an authorized test app.',
    ],
    acceptance: [
      '核对预览的取值、算式及源记录归属。转单取消后核对无新增，保存演练样本后回读实际目标。发布同一草稿，再用普通岗位从正式入口保存并核对结果，确认预览源记录未进入正式列表。',
      'テスト画面で取得値、計算結果、元レコードの保存先を確認します。転記をキャンセルした場合は追加がないことを確認し、保存した場合は実際の転記先でレコードを確認します。同じ設定を公開した後、一般ユーザーで正式な入口から保存し、テストの元レコードが運用中の一覧に入っていないことを確認します。',
      'Verify lookup values, calculations, and where the source record is saved. Confirm cancel creates no destination record, then save an exercise record and check where it landed. Publish the same draft and replay with a regular user, checking the live result and confirming the preview source record stays out of the live list.',
    ],
  },
  {
    key: 'nativeMaintenanceWindow',
    label: ['维护期间仅指定人员可查记录', 'メンテナンス中は指定した担当者だけがレコードを閲覧', 'Limit record access to designated maintainers'],
    useCase: [
      '适合暂时关闭对其他人员的记录访问，同时由指定岗位核对台账。',
      '他の利用者によるレコード閲覧を一時停止し、指定した担当者だけが台帳を確認する場合に。',
      'For maintenance windows when designated staff need to review the ledger while access is paused for everyone else.',
    ],
    defaults: [
      '使用原生维护模式，指定具备所需记录权限的维护人员，并由应用管理员保留恢复入口。需要停用记录 API 时，列出指定与未指定身份、认证方式和接口，在目标租户实测后再承诺停用范围。',
      '標準のメンテナンスモードを使い、必要なレコード権限を持つ担当者を指定します。アプリ管理者は解除できる入口を確保します。レコードAPIの停止が必要な場合は、指定された利用者とそれ以外の利用者、認証方式、APIを明確にし、対象環境で確認してから停止範囲を合意します。',
      'Use native maintenance mode, designate staff with the record permissions they need, and keep a recovery entry point for an app administrator. If record API access must stop, list designated and non-designated accounts, authentication methods, and endpoints. Verify what is blocked in the target environment before committing to that scope.',
    ],
    acceptance: [
      '用同一记录核对维护前可访问。维护中用指定普通维护人、未指定普通用户和未指定管理员分别打开列表、详情。记录谁能读、谁收到维护提示，另核对管理员仍能打开设置入口。涉及记录 API 时，用这些身份对同一条记录验证约定的调用。关闭后恢复原名单，从原入口核对访问、样本记录和权限。',
      '開始前は同じレコードを閲覧できることを確認します。作業中は指定された一般担当者、指定されていない一般ユーザー、指定されていない管理者で一覧と詳細を開き、閲覧結果やメンテナンス表示を記録します。管理者が設定画面を開けることも確認します。レコードAPIが対象なら、同じレコードに対し各アカウントで合意した呼び出しを確認します。解除後は名簿を元に戻し、同じ入口からアクセスとサンプル、権限を確認します。',
      'Verify access to the same record before maintenance. During maintenance, open the list and record details as a designated regular user, a non-designated regular user, and a non-designated administrator. Record who can read the record and who sees the maintenance notice. Verify that the administrator can still open app settings. If record API access is in scope, run the agreed calls against the same record as each role. Turn maintenance off, restore the original roster, and recheck access, the sample, and permissions from the original entry point.',
    ],
  },
];

export const deliveryOptions = [
  { key: 'appStructure', label: ['应用结构', 'アプリの構成', 'App structure'], options: {
    auto,
    single: ['集中在一个 App', '1つのアプリにまとめる', 'Use one app'],
    multiple: ['多个 App 分工', '複数のアプリで役割を分ける', 'Use separate apps'],
  } },
  { key: 'workflow', label: ['流程', 'プロセス', 'Workflow'], options: {
    auto,
    status: ['只跟踪状态', 'ステータスの記録のみ', 'Track status only'],
    approval: ['单级审批', '単一段階の承認', 'Single-step approval'],
    multi: ['多角色审批与退回', '複数の役割による承認・差し戻し', 'Multi-role approval and returns'],
  } },
  { key: 'permissions', label: ['权限', 'アクセス権', 'Permissions'], options: {
    auto,
    app: ['按 App 控制访问', 'アプリ単位で制御', 'Control access by app'],
    role: ['按角色分权与隔离记录', '役割ごとにレコードへのアクセスを制限', 'Restrict records by role'],
  } },
  { key: 'code', label: ['自定义代码', 'カスタムコード', 'Custom code'], options: {
    auto,
    native: ['不编写自定义代码', 'カスタムコードを使わない', 'Use built-in features only'],
    custom: ['可使用自定义代码', 'カスタムコードを使用可', 'Allow custom code'],
  } },
  { key: 'ui', label: ['自定义界面范围', '画面のカスタマイズ範囲', 'Interface customization'], options: {
    auto,
    native: ['保留原生界面', '標準画面を使う', 'Keep the native interface'],
    actions: ['增加按钮或小组件', 'ボタンやウィジェットを追加', 'Add buttons or widgets'],
    page: ['定制部分页面', '一部のページをカスタマイズ', 'Customize selected pages'],
    full: ['完整定制业务界面', '業務画面全体をカスタマイズ', 'Customize the full workflow interface'],
  }, visible: ({ code }) => code !== 'native' },
  { key: 'mobile', label: ['手机端界面', 'モバイル画面', 'Mobile interface'], options: ({ code }) => (
    code === 'native' ? nativeMobileOptions : {
      ...nativeMobileOptions,
      enhanced: ['原生手机画面加功能', '標準のモバイル画面に機能を追加', 'Add features to the native mobile interface'],
      dedicated: ['定制手机专用页面', 'モバイル専用画面を作る', 'Build a dedicated mobile page'],
    }
  ) },
  { key: 'library', label: ['界面组件库', 'UI ライブラリ', 'UI library'], options: {
    auto, mui: ['MUI', 'MUI', 'MUI'], antd: ['Ant Design', 'Ant Design', 'Ant Design'],
  }, visible: ({ code, ui }) => code !== 'native' && customUiScopes.includes(ui) },
  { key: 'plugin', label: ['插件', 'プラグイン', 'Plug-ins'], options: {
    auto,
    avoid: ['优先避免引入插件', 'プラグイン導入を優先しない', 'Prefer to avoid plug-ins'],
    consider: ['可评估使用插件', 'プラグインの利用を検討可', 'Consider plug-ins'],
  } },
  { key: 'testing', label: ['测试深度', 'テスト範囲', 'Test coverage'], options: {
    auto,
    basic: ['主流程与关键边界', '主要フローと重要な境界条件', 'Main workflow and key edge cases'],
    roles: ['增加角色和例外场景', '役割と例外のテストを追加', 'Add role and exception scenarios'],
    regression: ['增加回归测试', '回帰テストを追加', 'Add regression checks'],
  } },
  { key: 'concurrency', label: ['并发与防重复', '同時操作と重複防止', 'Concurrency and duplicates'], options: {
    auto,
    protect: ['重点验证重复提交与并发更新', '二重送信と同時更新を重点確認', 'Test duplicate submissions and concurrent updates'],
  } },
  {
    key: 'forcePasswordChange',
    label: ['下次登录强制改密', '次回ログイン時のパスワード変更要求', 'Require a password change at next login'],
    description: [
      '新增用户或由管理员改密后，若需要用该账号做浏览器验收，可授权调整演示租户的此项设置。该设置作用于整个租户，执行前需再次确认。',
      '新規ユーザーや管理者がパスワードを変更したユーザーでブラウザー検証する場合、デモ環境での設定変更を許可できます。環境全体に適用されるため、変更直前に再確認します。',
      'For browser acceptance with a new user or after an admin resets a password, you can authorize this change in the demo tenant. It applies to the whole tenant and requires confirmation before saving.',
    ],
    options: {
      auto: ['未授权调整', '変更を許可しない', 'No authorization to change'],
      allowDisable: ['允许关闭，执行前确认', '無効化を許可し、変更直前に確認', 'Allow disabling, confirm before saving'],
    },
  },
];

export function deliveryOptionLabels(options, preferences) {
  return typeof options === 'function' ? options(preferences) : options;
}

export function resolveDeliveryPreferences(input = {}) {
  const selected = new Set(Array.isArray(input.presets) ? input.presets : []);
  const values = {};
  for (const { key, options, visible } of deliveryOptions) {
    const requested = input[key];
    const labels = deliveryOptionLabels(options, values);
    values[key] = (!visible || visible(values)) && Object.hasOwn(labels, requested) ? requested : 'auto';
  }
  values.presets = deliveryPresets
    .filter(({ key, choices = {} }) => selected.has(key)
      && Object.entries(choices).every(([option, value]) => values[option] === 'auto' || values[option] === value))
    .map(({ key }) => key);
  return values;
}

export function resolveDeliveryPresetChoices(explicit, selectedPresets) {
  const defaults = {};
  const compatible = [];
  for (const key of [...selectedPresets].reverse()) {
    const preset = deliveryPresets.find(({ key: presetKey }) => presetKey === key);
    if (!preset) continue;
    const choices = preset.choices ?? {};
    // The last selected preset takes precedence over incompatible earlier choices.
    if (Object.entries(choices).some(([option, value]) => Object.hasOwn(defaults, option) && defaults[option] !== value)) continue;
    Object.assign(defaults, choices);
    compatible.push(key);
  }
  return resolveDeliveryPreferences({ ...explicit, ...defaults, presets: compatible });
}

export function changeDeliveryOption(explicit, selectedPresets, key, value) {
  const nextExplicit = resolveDeliveryPreferences({ ...explicit, [key]: value });
  const compatible = selectedPresets.filter((presetKey) => {
    const presetValue = deliveryPresets.find((preset) => preset.key === presetKey)?.choices?.[key];
    return presetValue === undefined || presetValue === value;
  });
  return {
    explicit: nextExplicit,
    values: resolveDeliveryPresetChoices(nextExplicit, compatible),
  };
}

export function formatDeliveryPreferences(input) {
  const values = resolveDeliveryPreferences(input);
  const choices = deliveryOptions
    .filter(({ key }) => values[key] !== 'auto')
    .map(({ key, label, options }) => `${label[0]}：${deliveryOptionLabels(options, values)[values[key]][0]}`);
  const presets = deliveryPresets
    .filter(({ key }) => values.presets.includes(key))
    .flatMap(({ label, defaults, acceptance }) => [
      `交付预设：${label[0]}`,
      `默认做法：${defaults[0]}`,
      `复验标准：${acceptance[0]}`,
    ]);
  return [
    '【交付偏好 v1】',
    '未指定的交付偏好由实施方按业务评估，优先使用原生配置，至少验证主流程。',
    ...presets,
    ...choices,
  ].join('\n');
}

export function attachDeliveryPreferences(description, section, previousSection) {
  if (typeof description !== 'string' || !description.trim()) return description;
  const previousBlock = `\n\n${previousSection || section}`;
  const offset = description.lastIndexOf(previousBlock);
  const tail = offset === -1 ? '' : description.slice(offset + previousBlock.length);
  const replace = offset !== -1 && (!tail || (previousSection && tail.startsWith('\n')));
  const original = replace
    ? description.slice(0, offset) + tail
    : description;
  return original.trim() ? `${original}\n\n${section}` : original;
}
